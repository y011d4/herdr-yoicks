import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { herdr } from './herdr.ts';
import { lock } from './lock.ts';
import { E2E_ROOT, env, js, PRIV, PRIV_SOCK, PROD_PORT, previewDir, WORK, waitFn } from './util.ts';

/** herdr: the private herdr's socket it was started on (absent: the desktop's); a run refuses a preview on the other one */
/** orch: the Desks preview start wrote (orchConfig's JSON), each with its account */
export interface Preview {
  bin: string;
  port: string;
  webDir?: string;
  fakeClaude?: string;
  herdr?: string;
  orch?: string;
}
/** a Desk's own dir in a preview's data dir: its desk.json, env.json, state/ and orchestrator/ (internal/desk's desk.go) */
export const deskDir = (port: string, name: string) =>
  path.join(previewDir(port), 'data', 'herdr-yoicks', 'desks', name);

function previewEnv(p: Preview): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env };
  delete e.HERDR_BIN_PATH;
  delete e.YOICKS_WEB_DIR;
  delete e.YOICKS_CLAUDE_BIN;
  // an orchestrator gets no yoicks tools here, only its questions
  e.YOICKS_HEADLESS_NO_TOOLS = '1';
  if (p.fakeClaude) e.YOICKS_CLAUDE_BIN = p.fakeClaude;
  Object.assign(e, {
    HERDR_PLUGIN_STATE_DIR: path.join(previewDir(p.port), 'state'),
    HERDR_PLUGIN_CONFIG_DIR: path.join(previewDir(p.port), 'config'),
    // its own data dir: each Desk's dir (its to-dos and session among it) is in there
    XDG_DATA_HOME: path.join(previewDir(p.port), 'data'),
    HERDR_YOICKS_PORT: p.port,
    HERDR_YOICKS_HOST: '127.0.0.1',
  });
  if (p.webDir) e.YOICKS_WEB_DIR = p.webDir;
  return e;
}

export function readPreview(port: string): Preview | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(previewDir(port), 'preview.json'), 'utf8'));
  } catch {
    return null;
  }
}

export async function previewCtl(p: Preview, action: 'start' | 'stop'): Promise<void> {
  await new Promise<void>((res, rej) => {
    const c = spawn(p.bin, [action], { env: previewEnv(p), stdio: ['ignore', 'pipe', 'inherit'] });
    c.stdout!.resume();
    c.once('error', rej);
    c.once('exit', (code) => (code === 0 ? res() : rej(new Error(`${p.bin} ${action} exited ${code}`))));
  });
  if (action === 'start') {
    const h = await waitFn(
      () =>
        fetch(`http://127.0.0.1:${p.port}/healthz`)
          .then((r) => r.json())
          .then((j) => j.ok && j.herdrConnected),
      30_000,
      200,
    );
    if (h.timeout) throw env(`preview on ${p.port} not healthy`);
  }
}

/** The account $E2E_ROOT/.envrc pins: CLAUDE_CONFIG_DIR as direnv resolves it in wc-claude's dir. */
/** '' when it leaves CLAUDE_CONFIG_DIR unset: the default account (set even to ~/.claude, Claude Code reads a
 *  stale ~/.claude/.claude.json instead of ~/.claude.json, so "default" means unset). */
export function pinnedAccount(): string {
  const envrc = path.join(E2E_ROOT, '.envrc');
  if (!fs.existsSync(envrc)) throw env(`no account pinned (${envrc} missing)`);
  const e = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => k !== 'CLAUDE_CONFIG_DIR' && !k.startsWith('DIRENV_')),
  );
  fs.mkdirSync(path.join(WORK, 'wc-claude'), { recursive: true });
  const out =
    // biome-ignore lint/suspicious/noTemplateCurlyInString: sh's ${…}
    spawnSync('direnv', ['exec', path.join(WORK, 'wc-claude'), 'sh', '-c', 'printf "ok:%s" "${CLAUDE_CONFIG_DIR-}"'], {
      encoding: 'utf8',
      env: e,
    }).stdout ?? '';
  if (!out.startsWith('ok:')) throw env(`${envrc} not allowed (direnv allow it)`);
  const v = out.slice(3);
  if (v && !path.isAbsolute(v)) throw env('CLAUDE_CONFIG_DIR must be absolute');
  return v && path.normalize(v);
}

export const accountName = (account: string) => account || 'the default account (CLAUDE_CONFIG_DIR unset)';

/** Every Claude these checks start runs in the pinned account: the same CLAUDE_CONFIG_DIR, or none for the default. */
export function checkAccount(pane: string, name: string, account: string): void {
  const got = paneConfigDir(pane);
  if (got !== account)
    throw env(
      `${name} account mismatch (want ${accountName(account)}, got ${got === null ? 'no agent process' : got || 'unset'})`,
    );
}

/** The real claude on PATH, which the fake execs for wc-h2. */
const realClaude = (): string => spawnSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).stdout.trim();

// wc-h1 runs the fake claude, on an unlisted version (H6); wc-h2 the real one, in the pinned account. wc-o1 and wc-o2
// never start: their stopped Desks are the screens the checks sit on, each listing its account's agents. On the private
// herdr (`priv`) that is the account its panes run under (its HOME's: `herdr start` drops CLAUDE_CONFIG_DIR), else Tier 2's
export const orchConfig = (account: string | null, fake: string | null, priv = false) =>
  js({
    orchestrators: [
      ...['wc-o1', 'wc-o2'].map((name) => ({
        name,
        label: name.toUpperCase(),
        ...(priv
          ? { env: { CLAUDE_CONFIG_DIR: path.join(PRIV, '.claude') } }
          : account
            ? { env: { CLAUDE_CONFIG_DIR: account } }
            : {}),
      })),
      ...(fake
        ? [
            {
              name: 'wc-h1',
              label: 'WC-H1',
              // not a supported version (H6), and one that tells what became of each message (lifecycleSince: H17)
              env: { CLAUDE_CONFIG_DIR: path.join(E2E_ROOT, 'fake-claude'), FAKECLAUDE_VERSION: '9.9.9' },
            },
          ]
        : []),
      ...(fake && account !== null
        ? [
            {
              name: 'wc-h2',
              label: 'WC-H2',
              env: { ...(account ? { CLAUDE_CONFIG_DIR: account } : {}), FAKECLAUDE_REAL: realClaude() },
            },
          ]
        : []),
    ],
  });

export async function previewCmd(sub: string, o: Record<string, any>): Promise<number> {
  const port = String(o.port ?? '8395');
  if (port === PROD_PORT) throw env(`refusing port ${PROD_PORT} (production)`);
  if (sub !== 'stop' && (sub !== 'start' || !o.bin))
    throw new Error(
      'usage: preview start --bin PATH [--port N] [--web-dir DIR] [--fake-claude BIN] | preview stop [--port N]',
    );
  const unlock = await lock(); // never under a run; the holder process keeps the lock from the bridge
  try {
    const old = readPreview(port);
    // the record goes only once nothing answers on its port, whatever the stop said (a stop that timed out has
    // already dropped the bridge's pid file: a second one "succeeds"): a bridge still up stays on the herdr it began on
    if (old) {
      const said = await previewCtl(old, 'stop').then(
        () => '',
        (e) => (e as Error).message,
      );
      // quiet = refused; a request left hanging (a stopped process still holding the port) is not quiet
      const quiet = () =>
        fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) }).then(
          () => false,
          (e) => (e as Error).name !== 'TimeoutError',
        );
      if ((await waitFn(quiet, 5000, 200)).timeout) {
        throw env(`preview ${port} still answers after its stop${said ? ` (${said})` : ''}: stop its bridge by hand`);
      }
      if (said) console.log(`WARN ${said} (nothing answers on ${port}: stopped)`);
    }
    if (sub === 'stop') {
      fs.rmSync(path.join(previewDir(port), 'preview.json'), { force: true }); // no record: not running (herdr start/stop look)
      console.log(`preview ${port} stopped`);
      return 0;
    }
    const p: Preview = {
      bin: path.resolve(o.bin),
      port,
      webDir: o['web-dir'] && path.resolve(o['web-dir']),
      fakeClaude: o['fake-claude'] && path.resolve(o['fake-claude']),
      herdr: fs.existsSync(PRIV) ? PRIV_SOCK : undefined,
    };
    if (p.fakeClaude && path.basename(p.fakeClaude) !== 'claude')
      throw env('--fake-claude must be named claude (go build -o DIR/claude ./tools/fakeclaude)');
    if (p.fakeClaude) fs.mkdirSync(path.join(E2E_ROOT, 'fake-claude'), { recursive: true });
    // the orchestrators start with Tier 2's account (the bridge checks the started agent against it)
    const account = fs.existsSync(path.join(E2E_ROOT, '.envrc')) ? pinnedAccount() : null;
    fs.rmSync(previewDir(port), { recursive: true, force: true });
    for (const d of ['state', 'config']) fs.mkdirSync(path.join(previewDir(port), d), { recursive: true });
    p.orch = orchConfig(account, p.fakeClaude ?? null, !!p.herdr);
    // each Desk its dir (desk.json, env.json), their order config.json's desk_order (internal/desk's desk.go)
    const desks: { name: string; label: string; env?: Record<string, string> }[] = JSON.parse(p.orch).orchestrators;
    for (const { name, label, env } of desks) {
      fs.mkdirSync(deskDir(port, name), { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(deskDir(port, name), 'desk.json'), JSON.stringify({ label }, null, 2) + '\n', {
        mode: 0o600,
      });
      if (env)
        fs.writeFileSync(path.join(deskDir(port, name), 'env.json'), JSON.stringify(env, null, 2) + '\n', {
          mode: 0o600,
        });
    }
    fs.writeFileSync(
      path.join(previewDir(port), 'config', 'config.json'),
      JSON.stringify({ desk_order: desks.map((d) => d.name) }, null, 2) + '\n',
    );
    fs.writeFileSync(path.join(previewDir(port), 'preview.json'), js(p));
    await previewCtl(p, 'start');
    console.log(
      `preview ${port} up: http://127.0.0.1:${port} (token ${path.join(previewDir(port), 'state', 'token')}, account ${account === null ? 'none: Tier 1 only' : accountName(account)}, ` +
        `headless ${!p.fakeClaude ? 'none (no --fake-claude: the H items fail)' : account !== null ? 'wc-h1 (fake) and wc-h2 (real)' : 'wc-h1 (fake)'})`,
    );
    return 0;
  } finally {
    unlock();
  }
}

/** The CLAUDE_CONFIG_DIR of a pane's agent (its foreground process group leader), '' when unset, null without one. */
function paneConfigDir(pane: string): string | null {
  const pi = herdr(['pane', 'process-info', '--pane', pane]).process_info;
  const pid = pi?.foreground_process_group_id;
  if (!pid || pid === pi.shell_pid) return null;
  const v = fs
    .readFileSync(`/proc/${pid}/environ`, 'utf8')
    .split('\0')
    .find((kv) => kv.startsWith('CLAUDE_CONFIG_DIR='));
  return v ? path.normalize(v.slice('CLAUDE_CONFIG_DIR='.length)) : '';
}
