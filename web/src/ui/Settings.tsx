/** ui/Settings.tsx — #/settings (in ui/SettingsSheet.tsx): this device's notifications, the connection (the bridge,
 *  herdr and the last Claude Code check), the bridge's configuration (config.json, for every device: read from the
 *  bridge when the sheet opens, with what it masks; the keys it hasn't taken up yet, and its restart), sign-out and
 *  the app's version and build. */
import { Button, Group, Image, Paper, Stack, Switch, Text } from '@mantine/core';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { apiGet, apiPost, clearToken } from '../api.ts';
import { showToast, STORAGE_NOTIF } from '../notify.ts';
import { setAppState, store, subscribe } from '../store.ts';
import type { AppState, ClaudeCheck, ConfigResponse } from '../types.ts';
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

/** config.json as the bridge reads it (GET /api/config; read again when what waits for a restart changes, and once
 *  the app's link to the bridge is back): the Homes, what the bridge does for all of them, how it is reached, the
 *  launch profiles. */
function Config({ state }: { state: AppState | null }) {
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [error, setError] = useState('');
  const stale = (state?.configStale ?? []).join();
  const link = useLink();
  useEffect(() => {
    let gone = false;
    apiGet<ConfigResponse>('/api/config').then((c) => { if (!gone) { setConfig(c); setError(''); } }, (err: Error) => { if (!gone) setError(err.message); });
    return () => { gone = true; };
  }, [stale, link]);
  if (!config) return error ? <Section title="Bridge"><Row label="config.json" value={error} /></Section> : null;
  const { listen } = config;
  const from = [listen.hostFrom === 'env' ? 'host' : '', listen.portFrom === 'env' ? 'port' : ''].filter(Boolean).join(' and ');
  return (
    <>
      <Section title="Homes">
        {config.orchestrators.map((o) => (
          <Stack key={o.name} className="settings-row border-b border-(--color-border) px-4 py-3 last:border-b-0" gap={2} data-home={o.name}>
            <Group gap={8} wrap="nowrap">
              <Text fz={15} flex={1} truncate>{o.label || o.name}{o.label && o.label !== o.name ? <Text span c="dimmed" fz={13}>{` ${o.name}`}</Text> : null}</Text>
              <Text fz={13} c="dimmed" className="wrap-anywhere text-right">{o.claudeConfigDir || 'the default account'}</Text>
            </Group>
            {o.codexHome && <Text fz={12} c="dimmed">{`Codex home ${o.codexHome}`}</Text>}
            {o.otherEnv.length > 0 && <Text fz={12} c="dimmed">{`env ${o.otherEnv.join(', ')}`}</Text>}
            {o.problem && <Text fz={12} c="blocked">{o.problem}</Text>}
          </Stack>
        ))}
      </Section>

      <Section title="Bridge">
        <Row label="PR watch" value={config.prWatch ? 'On' : 'Off'} valueId="config-pr-watch" />
        <Row label="Periodic Claude Code check" value={config.canary ? 'On' : 'Off'} />
        <Row label="ntfy" value={config.notifyUrl ? `${config.notifyUrl.origin || 'set'}/\u2022\u2022\u2022\u2022` : 'Off'} valueId="config-ntfy" />
        <Row label="Public URL" value={config.publicUrl || 'Not set (Tailscale is found by itself)'} />
        <Row label="Listens on" value={`${listen.host}:${listen.port}${from ? ` (${from} from the environment)` : ''}`} />
      </Section>

      <Section title="Launch profiles">
        {config.launchProfiles.map((p) => <Row key={p.name} label={p.name} value={p.argv.join(' ')} />)}
      </Section>
      <Text id="config-note" fz={12} c="dimmed" px={4} mt={-10} mb={20}>
        {config.problem || 'From config.json on the PC, the same for every device. ntfy\u2019s address is never shown, nor an env value.'}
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
function Row({ label, value, valueId, children }: { label?: string; value?: string; valueId?: string; children?: ReactNode }) {
  return (
    <Group className="settings-row min-h-11 border-b border-(--color-border) px-4 py-3.5 last:border-b-0" gap={12} wrap="nowrap">
      {label ? <Text className="settings-row-label" flex={1} fz={15}>{label}</Text> : null}
      {value !== undefined ? <Text className="settings-row-value" id={valueId} fz={13} c="dimmed">{value}</Text> : null}
      {children}
    </Group>
  );
}
