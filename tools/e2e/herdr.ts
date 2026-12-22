import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { lock } from './lock.ts';
import { DEFAULT_ROOT, E2E_ROOT, env, js, PRIV, PRIV_SOCK, previewDir, privCliEnv, waitFn } from './util.ts';

export function herdr(args: string[]): any {
  const r = spawnSync('herdr', args, { encoding: 'utf8' });
  let j: any = null;
  try {
    j = JSON.parse(r.stdout || r.stderr);
  } catch {
    /* plain text output */
  }
  if (r.status !== 0 || j?.error) {
    const e = new Error(
      `herdr ${args.slice(0, 2).join(' ')}: ${j?.error?.message ?? (r.stderr || r.stdout).trim()}`,
    ) as Error & { code?: string };
    e.code = j?.error?.code;
    throw e;
  }
  return j?.result ?? r.stdout;
}

/** gonogo: the `setup --gonogo` process holding this run (pid + start time), the only record `block` may act on */
export interface Rec {
  dir: string;
  base: string;
  gonogo?: { pid: number; start: string };
  chrome?: { pid: number; dir: string };
  workspaces: string[];
  tabs: string[];
  panes: string[];
  reported: string[];
  names: Record<string, string>;
}

export const save = (rec: Rec) => fs.writeFileSync(path.join(rec.dir, 'e2e.json'), js(rec, null, 1));

function labelOf(kind: 'tab' | 'workspace', id: string): string | null {
  const l = herdr([kind, 'get', id])[kind]?.label;
  return typeof l === 'string' ? l : null; // a numeric label never matches
}

/** The one gate for every mutation: recorded by this run, and live-labelled wc- (ids are reused after a herdr restart). */
export function guard(rec: Rec, id: string): void {
  if (![...rec.workspaces, ...rec.tabs, ...rec.panes].includes(id))
    throw new Error(`REFUSED ${id}: not recorded by this run`);
  let tab: string | null = null;
  let ws = id;
  if (rec.panes.includes(id)) ({ tab_id: tab, workspace_id: ws } = herdr(['pane', 'get', id]).pane);
  else if (rec.tabs.includes(id)) {
    tab = id;
    ws = herdr(['tab', 'get', id]).tab.workspace_id;
  }
  const labels = [tab && labelOf('tab', tab), labelOf('workspace', ws)];
  if (!labels.some((l) => l?.startsWith('wc-'))) throw new Error(`REFUSED ${id}: live labels ${js(labels)} lack wc-`);
}

export function mutate(rec: Rec, id: string, args: string[]): any {
  guard(rec, id);
  return herdr(args);
}

export function record(rec: Rec, o: { workspace?: string; tab?: string; pane?: string }, name?: string): void {
  if (o.workspace && !rec.workspaces.includes(o.workspace)) rec.workspaces.push(o.workspace);
  if (o.tab && !rec.tabs.includes(o.tab)) rec.tabs.push(o.tab);
  if (o.pane && !rec.panes.includes(o.pane)) rec.panes.push(o.pane);
  if (name && o.pane) rec.names[name] = o.pane;
  save(rec);
}

/** Close what a run recorded (report-agent released first); idempotent, also for an earlier unfinished run.
 *  The record goes only once everything is closed or gone: what failed stays recorded for the next run. */
export function teardown(dir: string): void {
  let rec: Rec | null = null;
  try {
    rec = JSON.parse(fs.readFileSync(path.join(dir, 'e2e.json'), 'utf8'));
  } catch {
    /* nothing recorded */
  }
  killChrome(rec);
  // a just-killed Chrome's helpers may still write to its profile: retry, and never stop the closing for it
  const rm = (p: string) => {
    try {
      fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (e) {
      console.log(`WARN ${(e as Error).message}`);
    }
  };
  // the headless orchestrators it started stop (best-effort: stopping the preview ends them too)
  for (const n of Object.keys(rec?.names ?? {}).filter((k) => /^wc-h[12]$/.test(k))) stopHeadless(rec!.base, n);
  if (rec) {
    const r = rec;
    const step = (id: string, args: string[]): boolean => {
      try {
        mutate(r, id, args);
        return false;
      } catch (e) {
        if (/_not_found$/.test((e as { code?: string }).code ?? '')) return false;
        console.log(`WARN teardown ${id}: ${(e as Error).message}`);
        return true;
      }
    };
    const left = {
      // herdr 0.9.5's release-agent parses the pane id only before the options
      reported: r.reported.filter((p) => step(p, ['pane', 'release-agent', p, '--source', 'e2e', '--agent', 'claude'])),
      tabs: r.tabs.filter((t) => step(t, ['tab', 'close', t])),
      workspaces: r.workspaces.filter((w) => step(w, ['workspace', 'close', w])),
    };
    if (left.reported.length + left.tabs.length + left.workspaces.length) {
      save({ ...r, ...left, chrome: undefined, gonogo: undefined }); // a kept record is never an active go/no-go
      console.log(`WARN kept ${path.join(dir, 'e2e.json')}: ${js(left)} not closed`);
      rm(path.join(dir, 'chrome'));
      return;
    }
  }
  rm(dir);
}

/** The Chrome a run recorded, while its cmdline still names the run's profile (a reused pid is left alone). */
function killChrome(rec: Rec | null): void {
  const c = rec?.chrome;
  try {
    if (c && fs.readFileSync(`/proc/${c.pid}/cmdline`, 'utf8').includes(c.dir)) process.kill(c.pid, 'SIGKILL');
  } catch {
    /* gone */
  }
}

/** POST …/stop for a headless orchestrator of the preview at `base`; synchronous, for teardown (a signal
 *  too). The token goes on curl's stdin, never in its argv, which any local user can read. */
function stopHeadless(base: string, name: string): void {
  let token = '';
  try {
    token = fs.readFileSync(path.join(previewDir(new URL(base).port), 'state', 'token'), 'utf8').trim();
  } catch {
    return;
  }
  spawnSync('curl', ['-sf', '-m', '8', '-X', 'POST', '-H', '@-', `${base}/api/orchestrators/${name}/stop`], {
    input: `Authorization: Bearer ${token}\n`,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
}

export function teardownAll(): void {
  const runs = path.join(E2E_ROOT, 'run');
  for (const d of fs.existsSync(runs) ? fs.readdirSync(runs) : []) {
    try {
      teardown(path.join(runs, d));
    } catch (e) {
      console.log(`WARN teardown ${d}: ${(e as Error).message}`);
    }
  }
  try {
    const wsLabel = new Map<string, string>(
      herdr(['workspace', 'list']).workspaces.map((w: any) => [w.workspace_id, w.label]),
    );
    for (const t of herdr(['tab', 'list']).tabs) {
      const l = [t.label, wsLabel.get(t.workspace_id)];
      if (l.some((x) => typeof x === 'string' && x.startsWith('wc-')))
        console.log(`WARN unrecorded wc- tab left open: ${t.tab_id} ${js(l)}`);
    }
  } catch (e) {
    console.log(`WARN listing tabs: ${(e as Error).message}`);
  }
}

/** herdr start|stop: the private herdr (see PRIV). Headless (`herdr server`) under its own HOME and XDG dirs, so it
 *  never reads the desktop herdr's config (its plugins.json would start a second yoicks) nor shares its socket;
 *  no HERDR_* of the desktop's panes, no D-Bus (no desktop notifications), panes in /bin/sh. */
export async function herdrCmd(sub: string): Promise<number> {
  if (sub !== 'start' && sub !== 'stop') throw new Error('usage: herdr start|stop');
  if (PRIV_SOCK.length > 100) throw env(`${PRIV_SOCK} is too long for a unix socket: set a shorter E2E_ROOT`);
  // what herdr says, never a guess: a failed status call must not read as stopped (stop would drop a live server's dir)
  const running = (): boolean => {
    const r = spawnSync('herdr', ['status', 'server'], { encoding: 'utf8', env: privCliEnv() });
    const st = /^status: (running|not running)$/m.exec(r.stdout ?? '')?.[1];
    if (!st)
      throw env(
        `herdr status server: ${r.error?.message ?? ((r.stderr || r.stdout || '').trim() || `exit ${r.status}`)}`,
      );
    return st === 'running';
  };
  // the default root is the desktop herdr's, shared by every worker: a private herdr there would switch their runs too
  // through symlinks, the nearest existing ancestor's too (the default root may not exist yet)
  const real = (d: string): string => {
    const abs = path.resolve(d);
    try {
      return fs.realpathSync(abs);
    } catch {
      return path.dirname(abs) === abs ? abs : path.join(real(path.dirname(abs)), path.basename(abs));
    }
  };
  if (!process.env.E2E_ROOT || real(E2E_ROOT) === real(DEFAULT_ROOT))
    throw env('a private herdr needs an E2E_ROOT of its own (export E2E_ROOT=$(mktemp -d /tmp/e2e-XXXX))');
  const unlock = await lock();
  try {
    // a preview, and an unfinished run's record, stay on the herdr they began on: switching under them would guard ids
    // in one herdr and act on the other's
    const previews = fs
      .readdirSync(E2E_ROOT)
      .filter((d) => /^preview-\d+$/.test(d) && fs.existsSync(path.join(E2E_ROOT, d, 'preview.json')));
    if (previews.length)
      throw env(
        `stop this root's previews first (${previews.map((d) => `preview stop --port ${d.slice(8)}`).join(', ')})`,
      );
    const live = fs.existsSync(PRIV) && running();
    const runs = path.join(E2E_ROOT, 'run');
    const unfinished = () => fs.existsSync(runs) && fs.readdirSync(runs).length > 0;
    if (fs.existsSync(PRIV) && !live) {
      // a gone private herdr took its panes: only the runs' Chrome is left to end
      for (const d of fs.existsSync(runs) ? fs.readdirSync(runs) : []) {
        try {
          killChrome(JSON.parse(fs.readFileSync(path.join(runs, d, 'e2e.json'), 'utf8')));
        } catch {
          /* no record */
        }
      }
      fs.rmSync(runs, { recursive: true, force: true });
    }
    if (unfinished()) teardownAll();
    if (unfinished()) throw env(`unfinished runs left in ${runs}: teardown first`);
    if (sub === 'stop') {
      if (live) spawnSync('herdr', ['server', 'stop'], { env: privCliEnv(), stdio: 'ignore' });
      if ((await waitFn(() => !running(), 10_000, 200)).timeout)
        throw env(`the private herdr (${PRIV_SOCK}) did not stop`);
      fs.rmSync(PRIV, { recursive: true, force: true });
      console.log('private herdr stopped');
      return 0;
    }
    if (live) {
      console.log(`private herdr already running: ${PRIV_SOCK}`);
      return 0;
    }
    fs.mkdirSync(PRIV, { recursive: true });
    const e: NodeJS.ProcessEnv = {
      ...privCliEnv(),
      HOME: PRIV,
      XDG_CONFIG_HOME: path.join(PRIV, '.config'),
      XDG_STATE_HOME: path.join(PRIV, '.local/state'),
      XDG_DATA_HOME: path.join(PRIV, '.local/share'),
      XDG_CACHE_HOME: path.join(PRIV, '.cache'),
      SHELL: '/bin/sh',
    };
    delete e.HERDR_SOCKET_PATH; // the server's own place, under its HOME (= PRIV_SOCK)
    delete e.DBUS_SESSION_BUS_ADDRESS;
    delete e.CLAUDE_CONFIG_DIR; // its panes on its HOME's account, whoever starts it (orchConfig's priv)
    const log = fs.openSync(path.join(PRIV, 'server.log'), 'a');
    spawn('herdr', ['server'], { env: e, detached: true, stdio: ['ignore', log, log] }).unref();
    fs.closeSync(log);
    if ((await waitFn(running, 15_000, 200)).timeout)
      throw env(`the private herdr did not start (${path.join(PRIV, 'server.log')})`);
    console.log(`private herdr up: ${PRIV_SOCK}`);
    return 0;
  } finally {
    unlock();
  }
}
