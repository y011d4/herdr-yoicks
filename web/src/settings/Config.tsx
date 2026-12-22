/**
 * config.json for Settings (the bridge's own keys) and a Desk's settings (its entry): one read and one way to save
 * (useConfig), and what the bridge hasn't taken up yet, with its restart (ConfigStale).
 */
import { Button, Paper, Text } from '@mantine/core';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { confirmModal } from '../app/Modals.tsx';
import { orchestratorLabel } from '../desk/AgentRow.tsx';
import { apiGet, apiPatch, apiPost } from '../shared/api.ts';
import { showToast } from '../shared/notify.ts';
import { store, subscribe } from '../shared/store.ts';
import type { AppState, ConfigEdit, ConfigResponse, ConfigSaved } from '../types.ts';

// config.json's keys as the app names what they set
const KEY_NAMES: Record<string, string> = {
  host: 'the host',
  port: 'the port',
  notify_url: 'ntfy',
  orchestrators: 'the Desks',
  launch_profiles: 'the launch profiles',
};

/** The bridge runs itself again (POST /api/bridge/restart), after a word on what that cuts: it takes config.json up.
 *  true once the bridge said yes. */
async function restartBridge(state: AppState | null): Promise<boolean> {
  const busy = (state?.orchestrators ?? [])
    .filter((o) => o.headless.status === 'working' || o.headless.status === 'blocked')
    .map(orchestratorLabel);
  const cut = busy.length
    ? `${busy.join(', ')} ${busy.length > 1 ? 'are' : 'is'} in the middle of a turn: it is cut short, and told so. `
    : '';
  if (
    !(await confirmModal(
      'Restart the bridge?',
      `${cut}The Desks that run are resumed on their sessions. The app reconnects in a few seconds.`,
      'Restart',
      busy.length > 0,
    ))
  )
    return false;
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
export function ConfigStale({ state }: { state: AppState | null }) {
  const keys = state?.configStale ?? [];
  // a restart is on its way: no second one (it would cut the Desks just resumed) until the link has dropped and come
  // back, when the State says what is still to take up
  const [asked, setAsked] = useState(false);
  const link = useLink();
  useEffect(() => {
    if (!link) return () => setAsked(false);
  }, [link]);
  if (!keys.length) return null;
  const listen = keys.includes('host') || keys.includes('port');
  return (
    <Paper
      id="config-stale"
      withBorder
      radius={10}
      bg="dark.6"
      mb={20}
      px={16}
      py={12}
      className="border-(--color-blocked)"
    >
      <Text
        fz={14}
      >{`config.json changed: ${keys.map((k) => KEY_NAMES[k] ?? k).join(', ')}. The bridge takes it up when it restarts.`}</Text>
      {listen ? (
        <Text fz={13} c="dimmed" mt={6}>
          The host or port changed: restart it at the PC.
        </Text>
      ) : (
        <Button
          id="btn-restart-bridge"
          variant="default"
          mt={10}
          h={36}
          fz={13}
          disabled={asked}
          onClick={() => {
            void restartBridge(state).then((yes) => {
              if (yes) setAsked(true);
            });
          }}
        >
          {asked ? 'Restarting…' : 'Restart the bridge…'}
        </Button>
      )}
    </Paper>
  );
}

/** How a save went: `failed` is why not ('' = saved, or the file had changed, `conflict`: told by a toast, the change
 *  not made); `config` is the file as read right after (null: that read failed). */
export interface SaveResult {
  failed: string;
  conflict: boolean;
  config: ConfigResponse | null;
}

const REREAD_MS = 1500; // a save's read that failed is made again this much later

/** config.json as the bridge reads it (GET /api/config): read as this mounts, again when what waits for a restart changes
 *  and once the app's link to the bridge is back, and after each save. `save` sends a change over the file of a rev
 *  (PATCH /api/config; as read now, unless named): a file changed meanwhile, on the PC or by another device, is shown
 *  again instead, the change not made. `busy` from a save until the file it wrote has been read: no change over the old
 *  rev, which the bridge would refuse as one made on the PC. A read that fails after a save lets nothing go either: it
 *  is made again (REREAD_MS apart) until one lands. */
export function useConfig(state: AppState | null) {
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // the reads begun (only the last one's answer is shown), whether a PATCH is out (a read begun before it lets nothing
  // go), whether a save's file is still to be read (`owed`), the read whose answer is shown and that answer, and
  // whether there is still a place to show anything in
  const at = useRef({
    reads: 0,
    patching: false,
    owed: false,
    alive: true,
    shown: 0,
    config: null as ConfigResponse | null,
  });
  useEffect(() => {
    at.current.alive = true;
    return () => {
      at.current.alive = false;
    };
  }, []);
  const read = async (): Promise<ConfigResponse | null> => {
    const n = ++at.current.reads;
    const last = (): boolean => at.current.alive && n === at.current.reads;
    try {
      const c = await apiGet<ConfigResponse>('/api/config');
      if (last()) {
        at.current.owed = false;
        at.current.shown = n;
        at.current.config = c;
        setConfig(c);
        setError('');
        if (!at.current.patching) setBusy(false);
      }
      return c;
    } catch (err) {
      if (!last()) return null;
      setError((err as Error).message);
      // what is shown is from before the save: held, and read again (unless a newer read is on its way by then)
      if (at.current.owed)
        setTimeout(() => {
          if (last() && at.current.owed) void read();
        }, REREAD_MS);
      else if (!at.current.patching) setBusy(false);
      return null;
    }
  };
  const stale = (state?.configStale ?? []).join();
  const link = useLink();
  useEffect(() => {
    void read();
  }, [stale, link]);

  const save = async (change: Omit<ConfigEdit, 'baseRev'>, rev = config?.rev ?? ''): Promise<SaveResult> => {
    setBusy(true);
    at.current.patching = true;
    let conflict = false;
    try {
      (await apiPatch('/api/config', { baseRev: rev, ...change })) as ConfigSaved;
    } catch (err) {
      const e = err as Error & { code?: string };
      if (e.code !== 'conflict') {
        at.current.patching = false;
        if (at.current.alive) setBusy(false);
        return { failed: e.message, conflict: false, config: null };
      }
      conflict = true;
      showToast('config.json changed on the PC', 'It is shown as it is now: make the change again');
    }
    at.current.patching = false;
    at.current.owed = true;
    const before = at.current.reads; // a read begun after this one is of the file as saved, too
    const own = await read(); // busy until that read (or a later one) lands
    return { failed: '', conflict, config: own ?? (at.current.shown > before ? at.current.config : null) };
  };
  return { config, error, busy, save };
}
