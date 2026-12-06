#!/usr/bin/env node
/**
 * tools/e2e.ts: the headless-Chrome checks of the web UI (the gate before every deploy).
 * Dependency-free; run as `node tools/e2e.ts …` (Node >= 22.18 type stripping).
 *
 *   node tools/e2e.ts preview start --bin bin/yoicks [--port 8395] [--web-dir DIR] [--fake-claude BIN]
 *   node tools/e2e.ts preview stop [--port 8395]
 *   node tools/e2e.ts check --base http://127.0.0.1:8395 [--tier 1|2|1,2] [--only P10,P12] [--from ID | --until ID] [--profile DIR]
 *     (--from: that item and those after it; --until: the items before it. CI runs Tier 1 as both halves of one cut)
 *   node tools/e2e.ts setup --gonogo --base URL   # go/no-go: wc-less + a blocked wc-claude, held until SIGINT/SIGTERM
 *   node tools/e2e.ts block                       # go/no-go B5: report that wc-less as blocked
 *   node tools/e2e.ts teardown                    # clean every unfinished run
 *   node tools/e2e.ts herdr start|stop            # a private headless herdr for this E2E_ROOT
 *   node tools/e2e.ts shots --after DIR [--before DIR] --out DIR [--only screen-home,chat-user]   # the PR screenshots
 *   node tools/e2e.ts shots --serve DIR           # the same stand-in, to look by hand: DIR's components at #/shot
 *
 * shots needs no herdr and no bridge: it serves tools/shots-fixture.ts's made-up data and a web build for the shots
 * (DIR = a `pnpm exec vite build --mode shots` web/dist), and shoots, before and after: each full screen (the fixture's
 * `scenes`) on a phone and a PC (or the sizes it names: a short PC window), <scene>-<phone|pc|pc-short>.<side>.png, and
 * each component drawn alone at its sizes (web/src/shots.tsx: #/shot/<name>, whose list the after side's #/shot gives; a build without it, from before them,
 * gets a 1x1 PNG for each), <name>-<size>.<side>.png: its box with any dropdown it opened. It writes for each changed
 * one <name>.diff.png (where its pixels differ), and manifest.json (screen, or part: a component; which changed: the
 * PNGs' bytes differ; how many pixels) into --out. A component's shot has nothing of the app's layout in it, so a
 * change to that layout changes the full screens alone. Each shot gets a browser context of its own (the app keeps seen-done, the last Desk, drafts in localStorage), a frozen clock (the fixture's T0 + 30s), UTC,
 * en-US, no animations (CSS transitions off: Mantine's JS-timed ones then show their end state two frames in), its
 * images decoded, and Chrome's software raster drawing every frame whole (no GPU, no partial raster: on CI's
 * emulated GPU the anti-aliased rim of an overlay, the chat's ↓ over a card, once came out a step off in 18 pixels,
 * main's side only, which failed an approval), so the same build shoots the same bytes. CJK text is drawn from one
 * font the tool fetches (CJK_FONT, below: the runners have none), and the shots stop where Japanese would be boxes. CI
 * (.github/workflows/screenshots.yml, then screenshots-publish.yml) posts the changed ones on the PR and keeps its
 * `screenshots` status pending until the user approves them with the box in its comment.
 *
 * A preview is a throwaway bridge (state/config under $E2E_ROOT/preview-<port>, `env -u HERDR_BIN_PATH`)
 * over the REAL herdr, which production also shows, unless the root has a private herdr: `herdr start` runs a
 * headless `herdr server` under $E2E_ROOT/herdr (its own HOME, so none of the desktop herdr's config or plugins),
 * and while that dir exists every herdr call of this root and its previews go to that server, never to the
 * desktop's. With an E2E_ROOT of its own (and a port of its own), a run then shows nowhere and waits for no
 * other worker's. Tier 1 runs there; Tier 2's Claude needs the desktop's (its HOME, direnv). check/setup/teardown take $E2E_ROOT/lock
 * (E2E_ROOT defaults to ~/.local/state/herdr-yoicks-e2e) through a separate
 * `flock -n -o` holder process, so the lock lasts from setup to teardown and never reaches the
 * preview bridge or Chrome. Every mutation goes through guard(): only ids this run recorded in
 * $RUN/e2e.json whose live tab or workspace label starts with wc-. Each check prints
 * `PASS|FAIL <id> <measured> <condition>`; the exit code is the number of failures.
 * Tier 2 (real Claude) needs $E2E_ROOT/.envrc pinning CLAUDE_CONFIG_DIR (direnv allow'ed).
 * The headless orchestrators need --fake-claude (tools/fakeclaude built as `claude`): the preview then
 * has wc-h1 on it, for Tier 1's H items, and with an account pinned the real wc-h2 for H-T2 (the fake
 * execs the real claude for it: FAKECLAUDE_REAL; haiku, through its dir's settings.local.json). Both
 * with YOICKS_HEADLESS_NO_TOOLS=1. Without --fake-claude the H items fail (ENV) and the rest runs.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const DEFAULT_ROOT = path.join(os.homedir(), '.local/state/herdr-yoicks-e2e');
const E2E_ROOT = process.env.E2E_ROOT || DEFAULT_ROOT;
const LOCK = path.join(E2E_ROOT, 'lock');
const WORK = path.join(E2E_ROOT, 'work');
// A private herdr (`herdr start`): while $E2E_ROOT/herdr exists, everything this root runs (its herdr calls, the preview
// bridge) goes to that server's socket and never to the desktop's; a stopped one fails closed, never falls back.
const PRIV = path.join(E2E_ROOT, 'herdr');
const PRIV_SOCK = path.join(PRIV, '.config', 'herdr', 'herdr.sock'); // where herdr puts it under its own HOME
/** The env for a herdr CLI call to the private server: none of the desktop herdr's pane variables. */
const privCliEnv = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('HERDR_'))), HERDR_SOCKET_PATH: PRIV_SOCK });
const PRIV_AT_START = fs.existsSync(PRIV);
if (PRIV_AT_START) {
  for (const k of Object.keys(process.env)) if (k.startsWith('HERDR_')) delete process.env[k];
  process.env.HERDR_SOCKET_PATH = PRIV_SOCK;
}
const PROD_PORT = '8390';
const ASK_PROMPT = 'Use the AskUserQuestion tool exactly once to ask "Pick a fruit" with exactly three options: apple, banana, cherry. Do nothing else.';
const OK_PROMPT = 'Reply with exactly the word OK and nothing else.';
const NOTE_PROMPT = 'Read the file wc-note.txt in the current directory with the Read tool, then reply with its first line only.';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const enc = encodeURIComponent;
const js = JSON.stringify;
class EnvError extends Error {}
const env = (msg: string) => new EnvError(msg);

async function waitFn<T>(fn: () => T | Promise<T>, ms: number, step = 100): Promise<{ v: T; ms: number; timeout: boolean }> {
  const t0 = Date.now();
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => undefined as T);
    if (v) return { v, ms: Date.now() - t0, timeout: false };
    if (Date.now() - t0 >= ms) return { v, ms: Date.now() - t0, timeout: true };
    await sleep(step);
  }
}

// ── herdr, the guard, the run record ──────────────────────────────────────────

function herdr(args: string[]): any {
  const r = spawnSync('herdr', args, { encoding: 'utf8' });
  let j: any = null;
  try { j = JSON.parse(r.stdout || r.stderr); } catch { /* plain text output */ }
  if (r.status !== 0 || j?.error) {
    const e = new Error(`herdr ${args.slice(0, 2).join(' ')}: ${j?.error?.message ?? (r.stderr || r.stdout).trim()}`) as Error & { code?: string };
    e.code = j?.error?.code;
    throw e;
  }
  return j?.result ?? r.stdout;
}

/** gonogo: the `setup --gonogo` process holding this run (pid + start time), the only record `block` may act on */
interface Rec { dir: string; base: string; gonogo?: { pid: number; start: string }; chrome?: { pid: number; dir: string };
  workspaces: string[]; tabs: string[]; panes: string[]; reported: string[]; names: Record<string, string> }

const save = (rec: Rec) => fs.writeFileSync(path.join(rec.dir, 'e2e.json'), js(rec, null, 1));

function labelOf(kind: 'tab' | 'workspace', id: string): string | null {
  const l = herdr([kind, 'get', id])[kind]?.label;
  return typeof l === 'string' ? l : null; // a numeric label never matches
}

/** The one gate for every mutation: recorded by this run, and live-labelled wc- (ids are reused after a herdr restart). */
function guard(rec: Rec, id: string): void {
  if (![...rec.workspaces, ...rec.tabs, ...rec.panes].includes(id)) throw new Error(`REFUSED ${id}: not recorded by this run`);
  let tab: string | null = null;
  let ws = id;
  if (rec.panes.includes(id)) ({ tab_id: tab, workspace_id: ws } = herdr(['pane', 'get', id]).pane);
  else if (rec.tabs.includes(id)) { tab = id; ws = herdr(['tab', 'get', id]).tab.workspace_id; }
  const labels = [tab && labelOf('tab', tab), labelOf('workspace', ws)];
  if (!labels.some((l) => l?.startsWith('wc-'))) throw new Error(`REFUSED ${id}: live labels ${js(labels)} lack wc-`);
}

function mutate(rec: Rec, id: string, args: string[]): any {
  guard(rec, id);
  return herdr(args);
}

function record(rec: Rec, o: { workspace?: string; tab?: string; pane?: string }, name?: string): void {
  if (o.workspace && !rec.workspaces.includes(o.workspace)) rec.workspaces.push(o.workspace);
  if (o.tab && !rec.tabs.includes(o.tab)) rec.tabs.push(o.tab);
  if (o.pane && !rec.panes.includes(o.pane)) rec.panes.push(o.pane);
  if (name && o.pane) rec.names[name] = o.pane;
  save(rec);
}

/** Close what a run recorded (report-agent released first); idempotent, also for an earlier unfinished run.
 *  The record goes only once everything is closed or gone: what failed stays recorded for the next run. */
function teardown(dir: string): void {
  let rec: Rec | null = null;
  try { rec = JSON.parse(fs.readFileSync(path.join(dir, 'e2e.json'), 'utf8')); } catch { /* nothing recorded */ }
  killChrome(rec);
  // a just-killed Chrome's helpers may still write to its profile: retry, and never stop the closing for it
  const rm = (p: string) => { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.log(`WARN ${(e as Error).message}`); } };
  // the headless orchestrators it started stop (best-effort: stopping the preview ends them too)
  for (const n of Object.keys(rec?.names ?? {}).filter((k) => /^wc-h[12]$/.test(k))) stopHeadless(rec!.base, n);
  if (rec) {
    const r = rec;
    const step = (id: string, args: string[]): boolean => {
      try { mutate(r, id, args); return false; } catch (e) {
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
  try { if (c && fs.readFileSync(`/proc/${c.pid}/cmdline`, 'utf8').includes(c.dir)) process.kill(c.pid, 'SIGKILL'); } catch { /* gone */ }
}

/** POST …/stop for a headless orchestrator of the preview at `base`; synchronous, for teardown (a signal
 *  too). The token goes on curl's stdin, never in its argv, which any local user can read. */
function stopHeadless(base: string, name: string): void {
  let token = '';
  try { token = fs.readFileSync(path.join(previewDir(new URL(base).port), 'state', 'token'), 'utf8').trim(); } catch { return; }
  spawnSync('curl', ['-sf', '-m', '8', '-X', 'POST', '-H', '@-', `${base}/api/orchestrators/${name}/stop`],
    { input: `Authorization: Bearer ${token}\n`, stdio: ['pipe', 'ignore', 'ignore'] });
}

function teardownAll(): void {
  const runs = path.join(E2E_ROOT, 'run');
  for (const d of fs.existsSync(runs) ? fs.readdirSync(runs) : []) {
    try { teardown(path.join(runs, d)); } catch (e) { console.log(`WARN teardown ${d}: ${(e as Error).message}`); }
  }
  try {
    const wsLabel = new Map<string, string>(herdr(['workspace', 'list']).workspaces.map((w: any) => [w.workspace_id, w.label]));
    for (const t of herdr(['tab', 'list']).tabs) {
      const l = [t.label, wsLabel.get(t.workspace_id)];
      if (l.some((x) => typeof x === 'string' && x.startsWith('wc-'))) console.log(`WARN unrecorded wc- tab left open: ${t.tab_id} ${js(l)}`);
    }
  } catch (e) { console.log(`WARN listing tabs: ${(e as Error).message}`); }
}

// ── lock: a detached `flock -n -o` holder lives as long as our pipe to it ────────

async function lock(): Promise<() => void> {
  fs.mkdirSync(E2E_ROOT, { recursive: true });
  const p = spawn('flock', ['-n', '-E', '75', '-o', LOCK, 'sh', '-c', 'echo locked; exec cat >/dev/null'],
    { stdio: ['pipe', 'pipe', 'inherit'], detached: true });
  const got = await new Promise<boolean>((res, rej) => {
    p.stdout!.once('data', () => res(true));
    p.once('exit', () => res(false));
    p.once('error', (e) => rej(env(`flock: ${e.message}`)));
  });
  if (!got) throw env('another e2e run');
  if (spawnSync('flock', ['-n', LOCK, 'true']).status === 0) throw env('run without lock');
  // this process chose its herdr (its env) at its start; a herdr start|stop since then would leave it on the other
  if (fs.existsSync(PRIV) !== PRIV_AT_START) { p.stdin!.end(); throw env('the root switched herdr since this command started: run it again'); }
  return () => p.stdin!.end();
}

// ── preview bridge ───────────────────────────────────────────────────────────

/** herdr: the private herdr's socket it was started on (absent: the desktop's); a run refuses a preview on the other one */
/** orch: the config.json preview start wrote, its Desks with their account (the bridge moves them into their dirs at its start) */
interface Preview { bin: string; port: string; webDir?: string; fakeClaude?: string; herdr?: string; orch?: string }
const previewDir = (port: string) => path.join(E2E_ROOT, `preview-${port}`);
/** a Desk's own dir in a preview's data dir: its desk.json, env.json, state/ and orchestrator/ (desks.go) */
const deskDir = (port: string, name: string) => path.join(previewDir(port), 'data', 'herdr-yoicks', 'desks', name);

function previewEnv(p: Preview): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env };
  delete e.HERDR_BIN_PATH;
  delete e.YOICKS_WEB_DIR;
  delete e.YOICKS_CLAUDE_BIN;
  // an orchestrator gets no yoicks tools here, only its questions
  e.YOICKS_HEADLESS_NO_TOOLS = '1';
  if (p.fakeClaude) e.YOICKS_CLAUDE_BIN = p.fakeClaude;
  Object.assign(e, { HERDR_PLUGIN_STATE_DIR: path.join(previewDir(p.port), 'state'), HERDR_PLUGIN_CONFIG_DIR: path.join(previewDir(p.port), 'config'),
    // its own data dir: each Desk's dir (its to-dos and session among it) is in there
    XDG_DATA_HOME: path.join(previewDir(p.port), 'data'), HERDR_YOICKS_PORT: p.port, HERDR_YOICKS_HOST: '127.0.0.1' });
  if (p.webDir) e.YOICKS_WEB_DIR = p.webDir;
  return e;
}

function readPreview(port: string): Preview | null {
  try { return JSON.parse(fs.readFileSync(path.join(previewDir(port), 'preview.json'), 'utf8')); } catch { return null; }
}

async function previewCtl(p: Preview, action: 'start' | 'stop'): Promise<void> {
  await new Promise<void>((res, rej) => {
    const c = spawn(p.bin, [action], { env: previewEnv(p), stdio: ['ignore', 'pipe', 'inherit'] });
    c.stdout!.resume();
    c.once('error', rej);
    c.once('exit', (code) => (code === 0 ? res() : rej(new Error(`${p.bin} ${action} exited ${code}`))));
  });
  if (action === 'start') {
    const h = await waitFn(() => fetch(`http://127.0.0.1:${p.port}/healthz`).then((r) => r.json()).then((j) => j.ok && j.herdrConnected), 30_000, 200);
    if (h.timeout) throw env(`preview on ${p.port} not healthy`);
  }
}

/** The account $E2E_ROOT/.envrc pins: CLAUDE_CONFIG_DIR as direnv resolves it in wc-claude's dir. */
/** '' when it leaves CLAUDE_CONFIG_DIR unset: the default account (set even to ~/.claude, Claude Code reads a
 *  stale ~/.claude/.claude.json instead of ~/.claude.json, so "default" means unset). */
function pinnedAccount(): string {
  const envrc = path.join(E2E_ROOT, '.envrc');
  if (!fs.existsSync(envrc)) throw env(`no account pinned (${envrc} missing)`);
  const e = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'CLAUDE_CONFIG_DIR' && !k.startsWith('DIRENV_')));
  fs.mkdirSync(path.join(WORK, 'wc-claude'), { recursive: true });
  const out = spawnSync('direnv', ['exec', path.join(WORK, 'wc-claude'), 'sh', '-c', 'printf "ok:%s" "${CLAUDE_CONFIG_DIR-}"'],
    { encoding: 'utf8', env: e }).stdout ?? '';
  if (!out.startsWith('ok:')) throw env(`${envrc} not allowed (direnv allow it)`);
  const v = out.slice(3);
  if (v && !path.isAbsolute(v)) throw env('CLAUDE_CONFIG_DIR must be absolute');
  return v && path.normalize(v);
}

const accountName = (account: string) => account || 'the default account (CLAUDE_CONFIG_DIR unset)';

/** Every Claude e2e.ts starts runs in the pinned account: the same CLAUDE_CONFIG_DIR, or none for the default. */
function checkAccount(pane: string, name: string, account: string): void {
  const got = paneConfigDir(pane);
  if (got !== account) throw env(`${name} account mismatch (want ${accountName(account)}, got ${got === null ? 'no agent process' : got || 'unset'})`);
}

/** The real claude on PATH, which the fake execs for wc-h2. */
const realClaude = (): string => spawnSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).stdout.trim();

// wc-h1 runs the fake claude, unverified version and all (H6); wc-h2 the real one, in the pinned account. wc-o1 and wc-o2
// never start: their stopped Desks are the screens the checks sit on, each listing its account's agents. On the private
// herdr (`priv`) that is the account its panes run under (its HOME's: `herdr start` drops CLAUDE_CONFIG_DIR), else Tier 2's
const orchConfig = (account: string | null, fake: string | null, priv = false) => js({ orchestrators: [
  ...['wc-o1', 'wc-o2'].map((name) => ({ name, label: name.toUpperCase(),
    ...(priv ? { env: { CLAUDE_CONFIG_DIR: path.join(PRIV, '.claude') } } : account ? { env: { CLAUDE_CONFIG_DIR: account } } : {}) })),
  ...(fake ? [{ name: 'wc-h1', label: 'WC-H1', env: { CLAUDE_CONFIG_DIR: path.join(E2E_ROOT, 'fake-claude'), FAKECLAUDE_VERSION: '0.0.0-e2e' } }] : []),
  ...(fake && account !== null ? [{ name: 'wc-h2', label: 'WC-H2', env: { ...(account ? { CLAUDE_CONFIG_DIR: account } : {}), FAKECLAUDE_REAL: realClaude() } }] : []),
] });

async function previewCmd(sub: string, o: Record<string, any>): Promise<number> {
  const port = String(o.port ?? '8395');
  if (port === PROD_PORT) throw env(`refusing port ${PROD_PORT} (production)`);
  if (sub !== 'stop' && (sub !== 'start' || !o.bin)) throw new Error('usage: preview start --bin PATH [--port N] [--web-dir DIR] [--fake-claude BIN] | preview stop [--port N]');
  const unlock = await lock(); // never under a run; the holder process keeps the lock from the bridge
  try {
    const old = readPreview(port);
    // the record goes only once nothing answers on its port, whatever the stop said (a stop that timed out has
    // already dropped the bridge's pid file: a second one "succeeds"): a bridge still up stays on the herdr it began on
    if (old) {
      const said = await previewCtl(old, 'stop').then(() => '', (e) => (e as Error).message);
      // quiet = refused; a request left hanging (a stopped process still holding the port) is not quiet
      const quiet = () => fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) })
        .then(() => false, (e) => (e as Error).name !== 'TimeoutError');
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
    const p: Preview = { bin: path.resolve(o.bin), port, webDir: o['web-dir'] && path.resolve(o['web-dir']), fakeClaude: o['fake-claude'] && path.resolve(o['fake-claude']),
      herdr: fs.existsSync(PRIV) ? PRIV_SOCK : undefined };
    if (p.fakeClaude && path.basename(p.fakeClaude) !== 'claude') throw env('--fake-claude must be named claude (go build -o DIR/claude ./tools/fakeclaude)');
    if (p.fakeClaude) fs.mkdirSync(path.join(E2E_ROOT, 'fake-claude'), { recursive: true });
    // the orchestrators start with Tier 2's account (the bridge checks the started agent against it)
    const account = fs.existsSync(path.join(E2E_ROOT, '.envrc')) ? pinnedAccount() : null;
    fs.rmSync(previewDir(port), { recursive: true, force: true });
    for (const d of ['state', 'config']) fs.mkdirSync(path.join(previewDir(port), d), { recursive: true });
    p.orch = orchConfig(account, p.fakeClaude ?? null, !!p.herdr);
    fs.writeFileSync(path.join(previewDir(port), 'config', 'config.json'), p.orch);
    // the start moves those Desks into their dirs (desk.json, env.json), as it would a config.json from before them
    fs.writeFileSync(path.join(previewDir(port), 'preview.json'), js(p));
    await previewCtl(p, 'start');
    console.log(`preview ${port} up: http://127.0.0.1:${port} (token ${path.join(previewDir(port), 'state', 'token')}, account ${account === null ? 'none: Tier 1 only' : accountName(account)}, ` +
      `headless ${!p.fakeClaude ? 'none (no --fake-claude: the H items fail)' : account !== null ? 'wc-h1 (fake) and wc-h2 (real)' : 'wc-h1 (fake)'})`);
    return 0;
  } finally {
    unlock();
  }
}

/** herdr start|stop: the private herdr (see PRIV). Headless (`herdr server`) under its own HOME and XDG dirs, so it
 *  never reads the desktop herdr's config (its plugins.json would start a second yoicks) nor shares its socket;
 *  no HERDR_* of the desktop's panes, no D-Bus (no desktop notifications), panes in /bin/sh. */
async function herdrCmd(sub: string): Promise<number> {
  if (sub !== 'start' && sub !== 'stop') throw new Error('usage: herdr start|stop');
  if (PRIV_SOCK.length > 100) throw env(`${PRIV_SOCK} is too long for a unix socket: set a shorter E2E_ROOT`);
  // what herdr says, never a guess: a failed status call must not read as stopped (stop would drop a live server's dir)
  const running = (): boolean => {
    const r = spawnSync('herdr', ['status', 'server'], { encoding: 'utf8', env: privCliEnv() });
    const st = /^status: (running|not running)$/m.exec(r.stdout ?? '')?.[1];
    if (!st) throw env(`herdr status server: ${r.error?.message ?? ((r.stderr || r.stdout || '').trim() || `exit ${r.status}`)}`);
    return st === 'running';
  };
  // the default root is the desktop herdr's, shared by every worker: a private herdr there would switch their runs too
  // through symlinks, the nearest existing ancestor's too (the default root may not exist yet)
  const real = (d: string): string => {
    const abs = path.resolve(d);
    try { return fs.realpathSync(abs); } catch { return path.dirname(abs) === abs ? abs : path.join(real(path.dirname(abs)), path.basename(abs)); }
  };
  if (!process.env.E2E_ROOT || real(E2E_ROOT) === real(DEFAULT_ROOT)) throw env('a private herdr needs an E2E_ROOT of its own (export E2E_ROOT=$(mktemp -d /tmp/e2e-XXXX))');
  const unlock = await lock();
  try {
    // a preview, and an unfinished run's record, stay on the herdr they began on: switching under them would guard ids
    // in one herdr and act on the other's
    const previews = fs.readdirSync(E2E_ROOT).filter((d) => /^preview-\d+$/.test(d) && fs.existsSync(path.join(E2E_ROOT, d, 'preview.json')));
    if (previews.length) throw env(`stop this root's previews first (${previews.map((d) => `preview stop --port ${d.slice(8)}`).join(', ')})`);
    const live = fs.existsSync(PRIV) && running();
    const runs = path.join(E2E_ROOT, 'run');
    const unfinished = () => fs.existsSync(runs) && fs.readdirSync(runs).length > 0;
    if (fs.existsSync(PRIV) && !live) { // a gone private herdr took its panes: only the runs' Chrome is left to end
      for (const d of fs.existsSync(runs) ? fs.readdirSync(runs) : []) {
        try { killChrome(JSON.parse(fs.readFileSync(path.join(runs, d, 'e2e.json'), 'utf8'))); } catch { /* no record */ }
      }
      fs.rmSync(runs, { recursive: true, force: true });
    }
    if (unfinished()) teardownAll();
    if (unfinished()) throw env(`unfinished runs left in ${runs}: teardown first`);
    if (sub === 'stop') {
      if (live) spawnSync('herdr', ['server', 'stop'], { env: privCliEnv(), stdio: 'ignore' });
      if ((await waitFn(() => !running(), 10_000, 200)).timeout) throw env(`the private herdr (${PRIV_SOCK}) did not stop`);
      fs.rmSync(PRIV, { recursive: true, force: true });
      console.log('private herdr stopped');
      return 0;
    }
    if (live) { console.log(`private herdr already running: ${PRIV_SOCK}`); return 0; }
    fs.mkdirSync(PRIV, { recursive: true });
    const e: NodeJS.ProcessEnv = { ...privCliEnv(), HOME: PRIV, XDG_CONFIG_HOME: path.join(PRIV, '.config'), XDG_STATE_HOME: path.join(PRIV, '.local/state'),
      XDG_DATA_HOME: path.join(PRIV, '.local/share'), XDG_CACHE_HOME: path.join(PRIV, '.cache'), SHELL: '/bin/sh' };
    delete e.HERDR_SOCKET_PATH; // the server's own place, under its HOME (= PRIV_SOCK)
    delete e.DBUS_SESSION_BUS_ADDRESS;
    delete e.CLAUDE_CONFIG_DIR; // its panes on its HOME's account, whoever starts it (orchConfig's priv)
    const log = fs.openSync(path.join(PRIV, 'server.log'), 'a');
    spawn('herdr', ['server'], { env: e, detached: true, stdio: ['ignore', log, log] }).unref();
    fs.closeSync(log);
    if ((await waitFn(running, 15_000, 200)).timeout) throw env(`the private herdr did not start (${path.join(PRIV, 'server.log')})`);
    console.log(`private herdr up: ${PRIV_SOCK}`);
    return 0;
  } finally {
    unlock();
  }
}

// ── CDP over Node's WebSocket ────────────────────────────────────────────────

type Cdp = { send: (method: string, params?: object, sessionId?: string) => Promise<any>; on: (fn: (m: any) => void) => void; close: () => void };

async function connectCdp(url: string): Promise<Cdp> {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let n = 0;
  const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void; method: string }>();
  const fns: Array<(m: any) => void> = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    const p = m.id ? pending.get(m.id) : undefined;
    if (p) { pending.delete(m.id); if (m.error) p.rej(new Error(`${p.method}: ${m.error.message}`)); else p.res(m.result); }
    else for (const f of fns) f(m);
  };
  return {
    send: (method, params = {}, sessionId) => new Promise((res, rej) => {
      pending.set(++n, { res, rej, method });
      ws.send(js({ id: n, method, params, sessionId }));
    }),
    on: (f) => fns.push(f),
    close: () => ws.close(),
  };
}

interface Req { t: number; method: string; url: string; body: any }
interface Frame { t: number; payload: string; msg?: any }

class Page {
  cdp!: Cdp; sid = ''; targetId = ''; proc!: ReturnType<typeof spawn>;
  reqs: Req[] = []; resps: Array<{ t: number; id: string; url: string; status: number; type: string; sw: boolean }> = [];
  wsSent: Frame[] = []; wsRecv: Frame[] = []; wsCreated: number[] = []; swFails = 0; refused: string[] = [];
  /** GETs whose URL contains `hold` are held unsent in `held` until release(): a bridge that answers late */
  hold: string | null = null; held: any[] = [];
  /** GETs answered here, not by the bridge: by a path the URL ends with, its JSON (W4: a question no transcript has) */
  fakes = new Map<string, unknown>();
  /** state frames aren't kept: stateMarkT is when the first one containing stateMark arrived (0: none yet) */
  stateMark = ''; stateMarkT = 0;
  c: Ctx;
  constructor(c: Ctx) { this.c = c; }

  S = (method: string, params: object = {}) => this.cdp.send(method, params, this.sid);

  async ev(expr: string): Promise<any> {
    const r = await this.S('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`eval: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  }
  until = (expr: string, ms: number, step = 50) => waitFn(() => this.ev(expr), ms, step);
  hash = () => this.ev('location.hash');
  async goto(hash: string) {
    // A phone's drawer of Desks a check left open, or shown again by a Back onto its entry that the step before set off (a
    // close of Settings or of an agent opened from it) and that lands only now, would take the next one's taps: closed,
    // then the hash again.
    const drawer = `!!document.querySelector('[data-desk-drawer]')`;
    for (let i = 0; ; i++) {
      if (await this.ev(drawer)) {
        await this.ev(`document.getElementById('btn-desk-drawer-close')?.click(), 1`);
        await this.until(`!document.querySelector('[data-desk-drawer]') && history.state?.deskDrawer === undefined`, 3000);
      }
      await this.ev(`location.hash = ${js(hash)}`);
      await sleep(300);
      if (i === 2 || !(await this.ev(drawer))) return;
    }
  }
  async load(url: string) {
    const loaded = new Promise<void>((res) => this.onceLoad = res);
    await this.S('Page.navigate', { url });
    await Promise.race([loaded, sleep(10_000)]);
  }
  onceLoad: () => void = () => {};
  /** `at`: the event's own time (ms since the epoch), its timeStamp in the page; else Chrome's when it dispatches it */
  touch = (type: string, pts: Array<[number, number]>, at?: number) =>
    this.S('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })), ...(at === undefined ? {} : { timestamp: at / 1000 }) });
  /** `dx`: px across too, as `dy` (a swipe). `stamped`: each event carries its planned time (stepMs apart, the lift holdMs after the last move), so what the page
   *  measures from their timeStamps (terminal.ts's fling velocity) doesn't hang on how long Chrome takes to deliver each:
   *  CDP waits for the renderer per non-passive touchmove, 12-50ms on an idle machine, hundreds under a CPU's load. */
  async drag(x: number, y: number, dy: number, steps: number, stepMs: number, holdMs = 0, stamped = false, dx = 0): Promise<number> {
    const t0 = Date.now();
    const at = (ms: number): number | undefined => (stamped ? t0 + ms : undefined);
    await this.touch('touchStart', [[x, y]], at(0));
    for (let i = 1; i <= steps; i++) { await sleep(stepMs); await this.touch('touchMove', [[x + (dx * i) / steps, y + (dy * i) / steps]], at(i * stepMs)); }
    if (holdMs) await sleep(holdMs);
    await this.touch('touchEnd', [], at(steps * stepMs + holdMs));
    return Date.now();
  }
  async tap(x: number, y: number, moveY = 0) {
    await this.touch('touchStart', [[x, y]]);
    if (moveY) await this.touch('touchMove', [[x, y + moveY]]);
    await sleep(30);
    await this.touch('touchEnd', []);
  }
  async pinch(x: number, y: number, from: number, to: number) {
    await this.touch('touchStart', [[x, y - from], [x, y + from]]);
    for (let i = 1; i <= 10; i++) { const d = from + ((to - from) * i) / 10; await sleep(16); await this.touch('touchMove', [[x, y - d], [x, y + d]]); }
    await this.touch('touchEnd', []);
    await sleep(200);
  }
  /** Center of the element `el` (a JS expression) after scrolling it into view, once it has stopped moving (5
   *  frames alike): an opening sheet or drawer slides it in (Mantine's transitions, far longer under CPU load),
   *  and a point taken on the way lands on whatever is there by the time of the tap (P16.toggle, under load). What
   *  stopped out of view is scrolled into view once more: content that came in above it meanwhile (Settings' config,
   *  read after the sheet opens) pushed it down, and a tap there would land on nothing (P13.signout). */
  async at(el: string): Promise<{ x: number; y: number }> {
    const r = await this.ev(`(async () => { const e = ${el}; if (!e) return null;
      const tick = () => new Promise((f) => (document.hidden ? setTimeout(f, 50) : requestAnimationFrame(() => f())));
      const center = () => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
      const settled = async () => {
        e.scrollIntoView({ block: 'center' });
        let last = '', still = 0;
        for (let i = 0; i < 300 && still < 5; i++) {
          await tick();
          const b = e.getBoundingClientRect(), k = [b.x, b.y, b.width, b.height].map(Math.round).join();
          still = k === last ? still + 1 : 0;
          last = k;
        }
        return center();
      };
      const p = await settled();
      return p.x < 0 || p.y < 0 || p.x > innerWidth || p.y > innerHeight ? settled() : p; })()`);
    if (!r) throw new Error(`no element: ${el}`);
    return r;
  }
  async tapEl(el: string) { const p = await this.at(el); await this.tap(p.x, p.y); return Date.now(); }
  /** Waits (10s at most) until a touch at p lands on `el`: a toast over it goes after 4s. */
  uncovered = (el: string, p: { x: number; y: number }) =>
    this.until(`(() => { const e = ${el}; return !!e && e.contains(document.elementFromPoint(${p.x}, ${p.y})); })()`, 10_000);
  /** Stops holding, and sends the held requests on; returns them (Fetch.requestPaused params). */
  async release(): Promise<any[]> {
    this.hold = null;
    const ps = this.held.splice(0);
    for (const p of ps) await this.S('Fetch.continueRequest', { requestId: p.requestId });
    return ps;
  }
  posts = (t: number, suffix: string) => this.reqs.filter((q) => q.t >= t && q.method === 'POST' && q.url.endsWith(suffix));
  /** The page's own API mutations go through the same guard: a UI bug must not reach a real agent. */
  async guardRequest(p: any) {
    if (this.hold && p.request.method === 'GET' && p.request.url.includes(this.hold)) { this.held.push(p); return; }
    const u = new URL(p.request.url);
    const fake = p.request.method === 'GET' ? this.fakes.get(u.pathname) : undefined;
    if (fake !== undefined) {
      await this.S('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify(fake)).toString('base64') }).catch(() => {});
      return;
    }
    try {
      const id = u.pathname.match(/^\/api\/(?:panes|agents)\/([^/]+)/)?.[1];
      // (the bridge's own restart and config.json are the preview's: the page talks to no other bridge)
      if (p.request.method !== 'GET' && u.pathname !== '/api/bridge/restart' && u.pathname !== '/api/config'
        && !/^\/api\/orchestrators\/(?:wc-h[12]\/(?:start|send|answer|interrupt|clear|stop|reload|rules|todos\/[0-9a-f]{6}))$/.test(u.pathname)) {
        if (!id) throw new Error(`REFUSED ${p.request.method} ${u.pathname}`);
        guard(this.c.rec, decodeURIComponent(id));
      }
      await this.S('Fetch.continueRequest', { requestId: p.requestId });
    } catch (e) {
      this.refused.push((e as Error).message);
      console.log((e as Error).message);
      await this.S('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    }
  }
}

// A runner's first Chrome start reads much of its ~450 MB install from a disk that is still cold: 0.6–17 s over 16
// fresh GitHub runners, against 0.1 s for each one's second start (so CI starts one early, in a step of its own). The
// timeout only bounds a Chrome that hangs: one that exits fails at once, with its stderr.
const CHROME_START_MS = 60_000;

// ── CJK text: one font, the same on every machine ────────────────────────────
// A fresh runner has no CJK font (a fixture's Japanese was shot as boxes), and a desk has whichever it has. So this
// tool's Chrome gets a fontconfig file of its own: the machine's fonts as they are, plus Noto Sans JP (its variable
// font: every weight), fetched once and checked by its SHA-256, and no other font that has kana, Han characters or CJK
// punctuation. Such text is then drawn from that one file wherever the tool runs; all other text as before (but where
// the machine's own default font is one of those: its Latin text then comes from the next). Linux only: elsewhere
// Chrome takes no fontconfig file, and the system has CJK fonts. Without the font (no network, and none cached) the
// machine's fonts are used as they are: only what draws CJK text then fails, where they have none.
const CJK_FONT = { file: 'NotoSansJP-VF.otf', sha256: '85e5ef353081175fb9f764f037c550dd4b5ad913cb030c0de98a5d4d4018014b',
  // notofonts/noto-cjk at its Sans2.004 release (SIL OFL 1.1)
  url: 'https://raw.githubusercontent.com/notofonts/noto-cjk/523d033d6cb47f4a80c58a35753646f5c3608a78/Sans/Variable/OTF/Subset/NotoSansJP-VF.otf' };

/** The fontconfig file for this tool's Chrome (none off Linux, or when the font can't be fetched), the font fetched when
 *  the cache doesn't have it. */
async function fontsConf(): Promise<string | undefined> {
  if (process.platform !== 'linux') return undefined;
  const dir = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'herdr-yoicks-e2e', `fonts-${CJK_FONT.sha256.slice(0, 12)}`);
  const file = path.join(dir, CJK_FONT.file);
  const sum = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  if (!fs.existsSync(file) || sum(fs.readFileSync(file)) !== CJK_FONT.sha256) {
    let got: Buffer | null = null;
    let why = '';
    for (let i = 0; i < 3 && !got; i++) {
      if (i) await sleep(2000 * i);
      try {
        const r = await fetch(CJK_FONT.url, { signal: AbortSignal.timeout(30_000) }); // the body too
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        got = Buffer.from(await r.arrayBuffer());
      } catch (e) { why = (e as Error).message; }
    }
    if (!got) {
      console.error(`the CJK font: ${why} (${CJK_FONT.url}): CJK text is left to this machine's fonts`);
      return undefined;
    }
    if (sum(got) !== CJK_FONT.sha256) throw env(`the CJK font: its SHA-256 is ${sum(got)}, not ${CJK_FONT.sha256} (${CJK_FONT.url})`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${file}.${process.pid}`, got);
    fs.renameSync(`${file}.${process.pid}`, file);
  }
  // a font other than that file having あ, 一 or 、 is out (by what it has: some CJK fonts name no CJK language)
  const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const conf = path.join(dir, 'fonts.conf');
  const text = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
  <dir>${x(dir)}</dir>
  <selectfont>
    <acceptfont><pattern><patelt name="file"><string>${x(file)}</string></patelt></pattern></acceptfont>
    <rejectfont>
${[0x3042, 0x4e00, 0x3001].map((c) => `      <pattern><patelt name="charset"><charset><int>0x${c.toString(16)}</int></charset></patelt></pattern>`).join('\n')}
    </rejectfont>
  </selectfont>
</fontconfig>
`;
  // whole, and only when it isn't there as it should be: another run's Chrome may be reading it
  if (!fs.existsSync(conf) || fs.readFileSync(conf, 'utf8') !== text) {
    fs.writeFileSync(`${conf}.${process.pid}`, text);
    fs.renameSync(`${conf}.${process.pid}`, conf);
  }
  return conf;
}

/** A page's expression: 'ok' when its Chrome draws each of `chars` as a character: none of them as the box drawn for
 *  a character no font has, or as nothing (nor the first two alike: that box, were the one compared with not it). */
const cjkDrawn = (chars: string) => `(() => { const c = document.createElement('canvas'); c.width = c.height = 48; const g = c.getContext('2d');
  g.font = '32px system-ui, sans-serif'; g.textBaseline = 'top';
  const draw = (s) => { g.clearRect(0, 0, 48, 48); g.fillText(s, 4, 4); return c.toDataURL(); };
  const none = [draw('\\u0378'), draw(' ')], all = [...new Set(${js(chars)})].map((ch) => [ch, draw(ch)]);
  const bad = all.filter(([, d], i) => none.includes(d) || (i === 1 && d === all[0][1])).map(([ch]) => ch);
  return bad.length ? 'no font draws ' + bad.slice(0, 12).join(' ') : 'ok'; })()`;
const CJK = /[\u3001-\u30ff\u4e00-\u9fff\uff01-\uff9f]/g; // kana, Han, their punctuation, full-width forms

/** Headless Chrome on `dir` as its user-data-dir; `url` resolves to the browser's CDP WebSocket once it listens.
 *  `fonts`: its fontconfig file (fontsConf). */
function startChrome(dir: string, args: string[], fonts?: string): { proc: ReturnType<typeof spawn>; url: Promise<string> } {
  fs.rmSync(path.join(dir, 'DevToolsActivePort'), { force: true });
  const t0 = Date.now();
  const proc = spawn('google-chrome-stable', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`,
    ...args, '--no-first-run', '--no-default-browser-check', 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'], env: fonts ? { ...process.env, FONTCONFIG_FILE: fonts } : process.env });
  let tail = '';
  proc.stderr!.on('data', (b) => { tail = (tail + b).slice(-2000); });
  // a spawn failure or an early exit rejects into the caller's teardown instead of waiting out the timeout
  const gone = new Promise<never>((_, rej) => {
    proc.on('error', (e) => rej(env(`chrome: ${e.message}`)));
    // stderr read to its end, or 0.5 s on: chrome_crashpad_handler holds it and can outlive Chrome
    proc.on('exit', (code, sig) => {
      const fail = () => rej(env(`chrome exited (${sig ?? code}) before it listened:\n${tail}`));
      proc.stderr!.once('close', fail);
      setTimeout(fail, 500);
    });
  });
  gone.catch(() => {});
  const url = (async () => {
    // a port from a Chrome that has exited since is no port: its exit reports it
    const listening = () => proc.exitCode === null && proc.signalCode === null
      && fs.readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0];
    const port = await Promise.race([waitFn(listening, CHROME_START_MS), gone]);
    if (port.timeout) throw env(`chrome did not start in ${CHROME_START_MS / 1000} s:\n${tail}`);
    console.log(`chrome started in ${Date.now() - t0} ms`);
    return (await (await fetch(`http://127.0.0.1:${port.v}/json/version`)).json()).webSocketDebuggerUrl as string;
  })();
  return { proc, url };
}

async function openPage(c: Ctx, profile?: string): Promise<Page> {
  const pg = new Page(c);
  const dir = profile ? path.resolve(profile) : path.join(c.rec.dir, 'chrome');
  fs.mkdirSync(dir, { recursive: true });
  // headless Linux swallows touchmoves within ~30px of the touchstart; 3 makes it ~8px, a phone's 8dp. Without touch
  // emulation headless has no pointer: the blink settings make it a PC's mouse (hover, fine), from the next document on
  const chrome = startChrome(dir, ['--touch-slop-distance=3',
    '--blink-settings=primaryPointerType=4,primaryHoverType=2,availablePointerTypes=4,availableHoverTypes=2'], await fontsConf());
  pg.proc = chrome.proc;
  if (pg.proc.pid) { c.rec.chrome = { pid: pg.proc.pid, dir }; save(c.rec); }
  pg.cdp = await connectCdp(await chrome.url);
  ({ targetId: pg.targetId } = await pg.cdp.send('Target.createTarget', { url: 'about:blank' }));
  ({ sessionId: pg.sid } = await pg.cdp.send('Target.attachToTarget', { targetId: pg.targetId, flatten: true }));
  pg.cdp.on((m) => {
    const p = m.params;
    if (m.method === 'Network.loadingFailed' && m.sessionId !== pg.sid) pg.swFails++;
    if (m.sessionId !== pg.sid) return;
    const t = Date.now();
    if (m.method === 'Page.loadEventFired') pg.onceLoad();
    else if (m.method === 'Network.requestWillBeSent') {
      let body: any = p.request.postData;
      try { body = JSON.parse(body); } catch { /* not JSON */ }
      pg.reqs.push({ t, method: p.request.method, url: p.request.url, body });
    } else if (m.method === 'Network.responseReceived') {
      pg.resps.push({ t, id: p.requestId, url: p.response.url, status: p.response.status, type: p.type, sw: !!p.response.fromServiceWorker });
    } else if (m.method === 'Network.webSocketCreated') pg.wsCreated.push(t);
    else if (m.method === 'Network.webSocketFrameSent') pg.wsSent.push({ t, payload: p.response.payloadData });
    else if (m.method === 'Network.webSocketFrameReceived') {
      const payload: string = p.response.payloadData;
      if (/^\{"type":"state"/.test(payload)) { // big and frequent: only the marked one's time is kept
        if (pg.stateMark && !pg.stateMarkT && payload.includes(pg.stateMark)) pg.stateMarkT = t;
        return;
      }
      let msg: any;
      try { msg = JSON.parse(payload); } catch { return; }
      if (msg.type === 'pane_output' && !c.rec.panes.includes(msg.paneId)) return;
      pg.wsRecv.push({ t, payload, msg });
    } else if (m.method === 'Fetch.requestPaused') void pg.guardRequest(p);
  });
  await pg.S('Page.enable');
  await pg.S('Network.enable');
  await pg.S('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
  await mobile(pg, true);
  await pg.cdp.send('Browser.grantPermissions', { origin: c.base, permissions: ['notifications'] });
  return pg;
}

/** A 390x844 phone with touch, or a PC (mouse, 1x). */
async function mobile(pg: Page, on: boolean): Promise<void> {
  await pg.S('Emulation.setDeviceMetricsOverride', on ? { width: 390, height: 844, deviceScaleFactor: 3, mobile: true } : { width: 1280, height: 844, deviceScaleFactor: 1, mobile: false });
  await pg.S('Emulation.setTouchEmulationEnabled', on ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await sleep(300);
}


// ── context, setup ───────────────────────────────────────────────────────────

interface Ctx { base: string; port: string; token: string; rec: Rec; pg: Page; preview: Preview | null;
  build: { vite: boolean; hash: string | null; swName: string; assets: string[] }; failures: number; out: string[] }

async function api(c: Ctx, method: string, p: string, body?: object): Promise<any> {
  const r = await fetch(c.base + p, { method, headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: body && js(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${js(j)}`);
  return j;
}
const allPanes = (st: any): any[] => st.workspaces.flatMap((w: any) => w.tabs.flatMap((t: any) => t.panes));
const paneOf = async (c: Ctx, id: string) => allPanes(await api(c, 'GET', '/api/state')).find((p) => p.paneId === id);
const screen = (id: string): string => String(herdr(['pane', 'read', id, '--source', 'visible', '--format', 'text']));

function result(c: Ctx, ok: boolean, id: string, measured: string, cond: string): void {
  const line = `${ok ? 'PASS' : 'FAIL'} ${id} ${measured.replace(/\s+/g, '_') || '-'} ${cond}`;
  c.out.push(line);
  if (!ok) c.failures++;
}

async function newTab(c: Ctx, ws: string, label: string): Promise<string> {
  const r = herdr(['tab', 'create', '--workspace', ws, '--cwd', WORK, '--label', label, '--no-focus']);
  record(c.rec, { tab: r.tab.tab_id, pane: r.root_pane.pane_id }, label.slice(3));
  return r.root_pane.pane_id;
}

/** A just-started claude: accept the folder-trust prompt if it shows, then wait until it is idle. The prompt's
 *  default is "No, exit" (Enter alone would quit), so Enter goes only once the cursor is on "Yes, I trust…". */
async function agentReady(c: Ctx, pane: string, ms: number): Promise<void> {
  const r = await waitFn(async () => {
    const st = (await paneOf(c, pane))?.agent?.status;
    if (st === 'idle' || st === 'done') return true;
    const s = screen(pane);
    if (!/Yes, I trust this folder/.test(s)) return false;
    mutate(c.rec, pane, ['pane', 'send-keys', pane, /❯\s*(?:\d+\.\s*)?Yes, I trust/.test(s) ? 'enter' : 'down']);
    return false;
  }, ms, 1000);
  if (r.timeout) throw env('no trust prompt or agent not started');
}

/** The CLAUDE_CONFIG_DIR of a pane's agent (its foreground process group leader), '' when unset, null without one. */
function paneConfigDir(pane: string): string | null {
  const pi = herdr(['pane', 'process-info', '--pane', pane]).process_info;
  const pid = pi?.foreground_process_group_id;
  if (!pid || pid === pi.shell_pid) return null;
  const v = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').find((kv) => kv.startsWith('CLAUDE_CONFIG_DIR='));
  return v ? path.normalize(v.slice('CLAUDE_CONFIG_DIR='.length)) : '';
}

async function setup(c: Ctx, needs: Set<string>): Promise<void> {
  let account = '';
  const fake = c.preview?.fakeClaude ?? null;
  if (needs.has('claude') || needs.has('hl2')) {
    account = pinnedAccount();
    // preview start gave the orchestrators that account as env (its record has the config.json it wrote); one from before the .envrc has none
    if (c.preview?.orch !== orchConfig(account, fake, !!c.preview?.herdr)) throw env(`the preview's orchestrators are not pinned to ${accountName(account)} (restart it with preview start)`);
  }
  if (!needs.size) return;
  fs.mkdirSync(WORK, { recursive: true });
  const w = herdr(['workspace', 'create', '--cwd', WORK, '--label', 'wc-e2e', '--no-focus']);
  const ws = w.workspace.workspace_id;
  record(c.rec, { workspace: ws, tab: w.tab.tab_id, pane: w.root_pane.pane_id });
  const shell = needs.has('shell') ? await newTab(c, ws, 'wc-shell') : '';
  const less = needs.has('less') ? await newTab(c, ws, 'wc-less') : '';
  const stop = needs.has('stop') ? await newTab(c, ws, 'wc-stop') : ''; // a shell for P15 to stop
  const probe = needs.has('probe') ? await newTab(c, ws, 'wc-probe') : ''; // a second agent, for P18 to move above wc-less
  for (const id of [...c.rec.workspaces, ...c.rec.tabs, ...c.rec.panes]) {
    try { guard(c.rec, id); } catch { throw env(`wc- label not found for ${id}`); }
  }
  // and the guard refuses a real tab even when it is recorded (read-only: nothing is mutated)
  const real = herdr(['tab', 'list']).tabs.find((t: any) => !String(t.label).startsWith('wc-') && t.workspace_id !== ws &&
    !String(herdr(['workspace', 'get', t.workspace_id]).workspace.label).startsWith('wc-'));
  if (real) {
    let refused = false;
    try { guard({ ...c.rec, tabs: [real.tab_id] }, real.tab_id); } catch { refused = true; }
    if (!refused) throw env(`guard accepted the non-wc- tab ${real.tab_id}`);
  }
  for (const p of [shell, less, stop, probe].filter(Boolean)) {
    if ((await waitFn(() => screen(p).trim(), 15_000, 300)).timeout) throw env(`no shell prompt in ${p}`);
  }
  if (shell) mutate(c.rec, shell, ['pane', 'run', shell, 'seq 1 3000; echo wc-A']);
  if (less) {
    const file = path.join(WORK, 'wc-B.txt');
    fs.writeFileSync(file, Array.from({ length: 3000 }, (_, i) => `wc-B-${i + 1}\n`).join(''));
    // typed into the pane's shell (sh-like or fish): single quotes mean the same in both unless ' or \ is inside
    if (/['\\]/.test(file)) throw env(`E2E_ROOT must not contain ' or \\: ${E2E_ROOT}`);
    mutate(c.rec, less, ['pane', 'run', less, `less --mouse '${file}'`]);
    c.rec.reported.push(less);
    save(c.rec);
    mutate(c.rec, less, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', 'idle', less]);
    const st = await waitFn(async () => { const a = (await paneOf(c, less))?.agent; return a?.name === 'claude' && a.status === 'idle'; }, 10_000, 300);
    if (st.timeout) throw env('report-agent not reflected');
    const rd = await waitFn(async () => (await api(c, 'GET', `/api/panes/${enc(less)}/read?source=visible&lines=200&format=ansi`)).appScroll === true, 10_000, 300);
    if (rd.timeout) throw env('no appScroll pane');
  }
  if (probe) {
    // a process in its foreground first, as wc-less's less: an agent pane whose shell is in the foreground has no known
    // account (the bridge's paneAccount), so no Desk would list it
    mutate(c.rec, probe, ['pane', 'run', probe, 'cat']);
    const fg = await waitFn(() => { const pi = herdr(['pane', 'process-info', '--pane', probe]).process_info;
      return !!pi?.foreground_process_group_id && pi.foreground_process_group_id !== pi.shell_pid; }, 10_000, 200);
    if (fg.timeout) throw env('wc-probe: cat not in the foreground');
    c.rec.reported.push(probe);
    save(c.rec);
    mutate(c.rec, probe, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', 'idle', probe]);
  }
  if (shell && (await waitFn(() => /^wc-A$/m.test(screen(shell)), 15_000, 300)).timeout) throw env('wc-shell output missing');
  if (needs.has('claude')) {
    const dir = path.join(WORK, 'wc-claude');
    fs.writeFileSync(path.join(dir, 'wc-note.txt'), 'wc-note-line-1\n');
    const out = await api(c, 'POST', '/api/agents', { profile: 'claude', cwd: dir, name: 'wc-claude', workspace: ws });
    record(c.rec, { pane: out.paneId, tab: herdr(['pane', 'get', out.paneId]).pane.tab_id }, 'claude');
    guard(c.rec, out.paneId);
    await agentReady(c, out.paneId, 30_000);
    // it gets its account from .envrc via direnv in its dir (POST /api/agents takes no env)
    checkAccount(out.paneId, 'wc-claude', account);
  }
}

// ── page probes ──────────────────────────────────────────────────────────────

const TERM = `document.getElementById('terminal-output')`;
const gapJs = `(() => { const e = ${TERM}; return e.scrollHeight - e.scrollTop - e.clientHeight })()`;
const fontJs = `parseFloat(getComputedStyle(${TERM}).fontSize)`;
const firstNum = (text: string): number | null => { const m = text.match(/^\s*(\d+)\s*$/m); return m ? +m[1] : null; };
// the first line from the top of the terminal's viewport that is a plain number (seq output)
const topLineJs = `(() => { const el = ${TERM}; const r = el.getBoundingClientRect(); const x = r.left + parseFloat(getComputedStyle(el).paddingLeft) + 2;
  for (let y = r.top + 2; y < r.top + 200; y += 3) {
    const c = document.caretRangeFromPoint(x, y); const box = c && c.startContainer.parentElement?.closest('#term-history,#term-live');
    if (!box) continue; const pre = document.createRange(); pre.setStart(box, 0); pre.setEnd(c.startContainer, c.startOffset);
    const all = box.textContent, at = pre.toString().length; const s = all.lastIndexOf('\\n', at - 1) + 1; let e = all.indexOf('\\n', at); if (e < 0) e = all.length;
    const m = all.slice(s, e).match(/^\\s*(\\d+)\\s*$/); if (m) return +m[1]; } return null; })()`;
const swState = (ms: number) => `Promise.race([navigator.serviceWorker.ready.then((r) => r.active && r.active.state), new Promise((r) => setTimeout(() => r(null), ${ms}))])`;
const cachesJs = `(async () => { const ks = await caches.keys(); const urls = ks.length ? (await (await caches.open(ks[0])).keys()).map((r) => r.url) : []; return { ks, urls }; })()`;
const notifsJs = `navigator.serviceWorker.ready.then((r) => r.getNotifications()).then((ns) => ns.map((n) => n.tag))`;

/** The screen the checks start from and come back to: wc-o2's Desk, never started. Its drawer of Desks (a phone's: its
 *  topbar's square opens it) lists its account's agents in its column: the run's (one account, as theirs). */
const BASE = '#/desk/wc-o2';
const DESKS_BTN = `document.getElementById('btn-desks')`;
/** The drawer's Desk column, its scroll box, and an agent's row there (its Desk's, not Other's; a tap on it opens its
 *  menu: on a phone Open, the drawer, then Stop). */
const DRAWER_LIST = `document.querySelector('[data-desk-drawer] #desk-panel')`;
const drawerRow = (pane: string) => `document.querySelector('[data-desk-drawer] :is([data-panel=needs], [data-panel=agents]) .agent-row[data-pane-id=${js(pane)}]')`;
/** An item of an agent row's open menu (`action`: herdr, show, ask, stop). */
const rowItem = (pane: string, action: string) => `document.querySelector('[data-agent-more=${js(pane)}] [data-action=${action}]')`;

/** BASE on screen, its drawer of Desks open (no row's menu open: goto closes one left open) with `pane`'s row in it. */
async function deskDrawer(c: Ctx, pane: string): Promise<void> {
  await c.pg.goto(BASE);
  if ((await c.pg.until(`!!${DESKS_BTN}`, 5000)).timeout) throw new Error(`no Desk square in ${BASE}'s topbar`);
  await c.pg.tapEl(DESKS_BTN);
  if ((await c.pg.until(`!!${drawerRow(pane)}`, 5000)).timeout) throw new Error(`no row of ${pane} in ${BASE}'s drawer of Desks`);
  await sleep(300); // its slide-in: a tap lands where the row ends up
}

/** Opens `pane` from its row in BASE's open drawer of Desks, as a phone does: a tap on the row, then its menu's Open. */
async function openFromRow(c: Ctx, pane: string): Promise<void> {
  await c.pg.tapEl(drawerRow(pane));
  if ((await c.pg.until(`!!${rowItem(pane, 'show')}`, 3000)).timeout) throw new Error(`no menu on ${pane}'s row`);
  await c.pg.tapEl(rowItem(pane, 'show'));
}

async function loadApp(c: Ctx, hash = BASE): Promise<void> {
  await c.pg.load(`${c.base}/?token=${enc(c.token)}${hash}`);
  await c.pg.until(`!!document.querySelector('#screen-desk-stopped, #screen-pane, #screen-settings')`, 8000);
}

const expectedCards = (st: any, scopeName?: string): number => {
  const scope = scopeName ? st.orchestrators.find((o: any) => o.name === scopeName)?.agents ?? null : null;
  return allPanes(st).filter((p) => p.agent && (!scope || scope.includes(p.paneId))).length;
};

// ── Tier 1 items ─────────────────────────────────────────────────────────────

async function p1(c: Ctx) {
  const m = await fetch(`${c.base}/manifest.webmanifest`);
  const ct = m.headers.get('content-type') ?? '';
  const icons: any[] = (await m.json()).icons ?? [];
  const fetchType = async (u: string) => { const r = await fetch(new URL(u, `${c.base}/`)); return `${r.status}:${r.headers.get('content-type')}`; };
  const got = await Promise.all(icons.map((i) => fetchType(i.src)));
  const maskable = icons.filter((i) => i.purpose === 'maskable').length;
  const dom = await c.pg.ev(`[document.querySelectorAll('link[rel=manifest]').length, document.querySelectorAll('meta[name=apple-mobile-web-app-capable]').length]`);
  const links: string[] = await c.pg.ev(`[...document.querySelectorAll('link[rel~=icon], link[rel=apple-touch-icon]')].map((l) => l.href)`);
  const linked = await Promise.all(links.map(fetchType));
  result(c, m.status === 200 && ct.startsWith('application/manifest+json') && got.length === 3 && got.every((g) => g === '200:image/png') && maskable === 1 &&
    dom.join() === '1,1' && linked.length === 3 && linked.every((g) => g.startsWith('200:image/')),
    'P1', `manifest=${m.status}:${ct},icons=${got.join('+')},maskable=${maskable},link/meta=${dom.join('/')},links=${linked.join('+')}`,
    'manifest 200 application/manifest+json; 3 icons 200 image/png, 1 maskable; 1 link[rel=manifest], 1 apple-mobile-web-app-capable; 3 icon links (ico, svg, apple-touch) 200 image/*');
}

async function p2(c: Ctx) {
  const { vite, swName, assets } = c.build;
  const re = vite ? /^herdr-yoicks-[0-9a-f]{8}$/ : /^herdr-yoicks-v\d+$/;
  const st = await c.pg.until(`${swState(1000)}.then((s) => s === 'activated' && s)`, 15_000, 200);
  await loadApp(c); // a ?token= navigation through the active SW: it must not be cached
  await sleep(1500);
  const { ks, urls } = await c.pg.ev(cachesJs);
  const paths = urls.map((u: string) => { const x = new URL(u); return x.pathname + x.search; });
  const missing = assets.filter((a) => !paths.includes(a));
  const q = paths.filter((p: string) => p.includes('?'));
  result(c, !st.timeout && ks.length === 1 && ks[0] === swName && re.test(swName) && paths.length === assets.length && !missing.length && !q.length,
    'P2.sw', `build=${vite ? 'vite' : 'legacy'},sw=${st.v},caches=${ks.join('+')},cached=${paths.length},assets=${assets.length},missing=${missing.join('+') || 0},query=${q.length}`,
    `activated; one cache = sw.js's name ~ ${re}; cached URLs = the asset list; none with '?'`);

  // offline reload: the page and the SW both offline (CDP network emulation is per target)
  const sw = (await c.pg.cdp.send('Target.getTargets')).targetInfos.find((t: any) => t.type === 'service_worker' && t.url.startsWith(c.base));
  const swSid = sw && (await c.pg.cdp.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).sessionId;
  const net = (offline: boolean, sid?: string) => c.pg.cdp.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, sid);
  if (swSid) { await c.pg.cdp.send('Network.enable', {}, swSid); await net(true, swSid); }
  await net(true, c.pg.sid);
  const fails0 = c.pg.swFails;
  const t0 = Date.now();
  await c.pg.S('Page.reload');
  const app = await c.pg.until(`document.readyState === 'complete' && !!document.getElementById('app')`, 8000);
  const viaSw = c.pg.resps.some((r) => r.t >= t0 && r.type === 'Document' && r.sw);
  const pageNet = await c.pg.ev(`fetch('/healthz').then(() => 'online', () => 'offline')`);
  await net(false, c.pg.sid);
  if (swSid) { await net(false, swSid); await c.pg.cdp.send('Target.detachFromTarget', { sessionId: swSid }); }
  result(c, !app.timeout && viaSw && pageNet === 'offline' && c.pg.swFails > fails0,
    'P2.offline', `app=${!app.timeout},docFromSW=${viaSw},page=${pageNet},swNetFails=${c.pg.swFails - fails0}`, 'offline reload (page and SW offline) still renders #app');
  await loadApp(c);

  const cc = async (p: string) => (await fetch(c.base + p)).headers.get('cache-control') ?? '';
  const sws = await cc('/sw.js');
  const root = await cc('/');
  const js1 = vite ? await cc(`/assets/index-${c.build.hash}.js`) : 'n/a';
  result(c, sws.includes('no-cache') && root.includes('no-cache') && (!vite || js1.includes('immutable')),
    'P2.headers', `sw.js=${sws},/=${root},assets=${vite ? js1 : 'legacy:no-/assets'}`, 'Cache-Control: /sw.js and / no-cache; /assets/*.js immutable (Vite build only)');
}

// The old build (P2.old, P2.downgrade) is a legacy one from before S0 or an earlier Vite build; the
// new one (P2.upgrade) a Vite build. P2.old records what it was served in the reused --profile, and
// the next two compare against that record: the upgrade must be served another cache and BUILD, the
// downgrade the recorded ones again. Without a record they fail.
async function p2Round(c: Ctx, id: string) {
  if (id === 'P2.upgrade' && !c.build.vite) {
    result(c, false, id, 'ENV:legacy-build-served', `${id} needs the vite build served (see the S0 old-SW round trip)`);
    return;
  }
  const re = c.build.vite ? /^herdr-yoicks-[0-9a-f]{8}$/ : /^herdr-yoicks-v\d+$/;
  const st = await c.pg.until(`${swState(1000)}.then((s) => s === 'activated' && s)`, 15_000, 200);
  if (id !== 'P2.old') for (let i = 0; i < 2; i++) { await c.pg.load(`${c.base}/${BASE}`); await sleep(1500); }
  await sleep(1000);
  const { ks } = await c.pg.ev(cachesJs);
  const n404 = c.pg.resps.filter((r) => r.status === 404).map((r) => new URL(r.url).pathname); // the first load's too
  let build = '';
  if (id === 'P2.downgrade') {
    await c.pg.goto('#/settings');
    // App version is in General, a part of its own since Settings has two (an older build's has none: the row is there)
    const row = `[...document.querySelectorAll('.settings-row')].find((r) => /App version/.test(r.textContent))`;
    const general = `document.querySelector('#screen-settings [data-part=general]')`;
    await c.pg.until(`!!${row} || !!${general}`, 3000);
    if (!(await c.pg.ev(`!!${row}`)) && (await c.pg.ev(`!!${general}`))) await settingsGeneral(c.pg);
    build = (await c.pg.until(`${row}?.textContent.match(/\\(([^)]+)\\)/)?.[1]`, 3000)).v ?? '';
  }
  // the served BUILD: a Vite build's JS hash, a legacy build's app.js constant
  const appBuild = c.build.vite ? c.build.hash : (await (await fetch(`${c.base}/app.js`)).text()).match(/BUILD\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const served = { cache: c.build.swName, build: appBuild ?? '' };
  const recFile = path.join(c.rec.chrome?.dir ?? c.rec.dir, 'e2e-p2-old.json');
  let old: typeof served | null = null;
  if (id === 'P2.old') fs.writeFileSync(recFile, js(served));
  else try { old = JSON.parse(fs.readFileSync(recFile, 'utf8')); } catch { /* no P2.old in this profile */ }
  // An upgrade renames the cache; BUILD (the JS hash) may stay, e.g. for a CSS-only change.
  const round = id === 'P2.old' || (old !== null && (id === 'P2.upgrade'
    ? old.cache !== served.cache
    : old.cache === served.cache && old.build === served.build));
  result(c, round && !st.timeout && ks.length === 1 && ks[0] === c.build.swName && re.test(ks[0]) && !n404.length && (id !== 'P2.downgrade' || build === appBuild),
    id, `served=${served.build}/${served.cache}${id === 'P2.old' ? '(recorded)' : `,old=${old ? `${old.build}/${old.cache}` : 'none'}`},sw=${st.v},caches=${ks.join('+')},404=${n404.join('+') || 0}${id === 'P2.downgrade' ? `,build=${build}` : ''}`,
    `only sw.js's cache (${re}) after ${id === 'P2.old' ? 'install' : '2 reloads'}; no 404${id === 'P2.old' ? '' : `; P2.old's record in the profile, and ${id === 'P2.upgrade' ? 'another cache' : 'its cache and BUILD again'}`}${id === 'P2.downgrade' ? '; Settings shows the old BUILD' : ''}`);
}

async function p3(c: Ctx) {
  const less = c.rec.names.less;
  const nav = async (url: string, want: string) => {
    await c.pg.goto(BASE);
    await c.pg.ev(`navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', url: ${js(url)} } })), 1`);
    return c.pg.until(`location.hash === ${js(want)}`, 2000);
  };
  const a = await nav(`#/pane/${enc(less)}`, `#/pane/${enc(less)}`);
  const o = (await api(c, 'GET', '/api/state')).orchestrators.find((x: any) => x.paneId && x.name.startsWith('wc-'));
  const b = o ? await nav(`#/pane/${enc(o.paneId)}`, `#/desk/${enc(o.name)}`) : null;
  result(c, !a.timeout && (!b || !b.timeout), 'P3', `pane=${a.timeout ? 'timeout' : `${a.ms}ms`},orch=${b ? (b.timeout ? 'timeout' : `${b.ms}ms`) : 'n/a(none running)'}`,
    "SW 'navigate' message -> hash within 2s; an orchestrator's pane -> its #/desk/<name>");
}

async function p7(c: Ctx) {
  const less = c.rec.names.less;
  await deskDrawer(c, less);
  const r = await deskRows(c, 'wc-o2');
  await c.pg.tapEl(drawerRow(less));
  const menu = await c.pg.until(`!!${rowItem(less, 'show')}`, 2000);
  const items: string[] = await c.pg.ev(`[...document.querySelectorAll('[data-agent-more=${js(less)}] [role=menuitem]')].map((e) => e.dataset.action)`);
  if (!menu.timeout) await c.pg.tapEl(rowItem(less, 'show'));
  const nav = await c.pg.until(`location.hash === ${js(`#/pane/${enc(less)}`)}`, 2000);
  result(c, r.ok && !menu.timeout && js(items) === js(['show', 'stop']) && !nav.timeout, 'P7',
    `rows(dom/state)=${r.s},menu=${ms(menu)}:${items.join('+')},open=${ms(nav)}`,
    `${BASE}'s drawer of Desks: one .agent-row in its column per agent of its account in /api/state; a tap on wc-less's opens its menu within 2s (a phone's on a stopped Desk: Open, Stop), its Open #/pane/<it> within 2s`);
}

/** Desk `name`'s rows in its open drawer of Desks (its column's, not Other's) = /api/state's agents of its account, within 5s. */
async function deskRows(c: Ctx, name: string): Promise<{ ok: boolean; s: string }> {
  let last = '';
  const r = await waitFn(async () => {
    const dom = await c.pg.ev(`document.querySelectorAll('[data-desk-drawer] :is([data-panel=needs], [data-panel=agents]) .agent-row').length`);
    const want = expectedCards(await api(c, 'GET', '/api/state'), name);
    last = `${dom}/${want}`;
    return dom === want;
  }, 5000, 300);
  return { ok: !r.timeout, s: last };
}

/** The stopped Desk of `name` (Start) within `wait`. */
async function stoppedDesk(c: Ctx, name: string, wait: number): Promise<{ ok: boolean; s: string }> {
  const r = await c.pg.until(`location.hash === ${js(`#/desk/${enc(name)}`)} && !!document.querySelector('#screen-desk-stopped #btn-desk-start')`, wait);
  return { ok: !r.timeout, s: ms(r) };
}

async function p8(c: Ctx) {
  const { pg } = c;
  const st = await api(c, 'GET', '/api/state');
  const running = st.orchestrators.filter((o: any) => o.paneId).map((o: any) => o.name);
  if (running.length) {
    result(c, true, 'P8', `n/a(running:${running.join('+')})`, 'needs no orchestrator running (/api/state)');
    return;
  }
  const first = st.orchestrators[0].name; // no Desk used last on this phone (cleared below): the first configured
  await pg.ev(`localStorage.removeItem('herdr_home')`);
  // a fresh document's history.length already counts its own entry: a replace keeps it, a push adds one
  const { identifier } = await pg.S('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__wcHist0 = history.length' });
  try { await pg.load(`${c.base}/`); } finally { await pg.S('Page.removeScriptToEvaluateOnNewDocument', { identifier }); }
  const root = await stoppedDesk(c, first, 3000);
  const [h1, h0] = await pg.ev(`[history.length, window.__wcHist0]`);
  // in the app: the hash assignment adds one entry, the redirect none
  const g0 = await pg.ev('history.length');
  await pg.ev(`location.hash = '#/desk'`);
  const desk = await stoppedDesk(c, first, 3000);
  const g1 = await pg.ev('history.length');
  // its agents: in its drawer of Desks (the history read before it opens: it has an entry of its own)
  const opened = !(await pg.until(`!!${DESKS_BTN}`, 3000)).timeout && (await pg.tapEl(DESKS_BTN), true);
  const rows = opened ? await deskRows(c, first) : { ok: false, s: 'no square' };
  result(c, root.ok && h1 === h0 && desk.ok && g1 === g0 + 1 && rows.ok, 'P8',
    `/=${root.s},history=${h0}->${h1};#/desk=${desk.s},history=${g0}->${g1};agents=${rows.s}`,
    `nothing running: / and #/desk are replaced by #/desk/${first} (the first configured) within 3s, a stopped Desk with Start (history.length +0, +1 for the #/desk assignment itself); its drawer of Desks' rows = /api/state's agents of its account`);
  await pg.goto(BASE);
}

async function p10(c: Ctx) {
  const { pg, rec } = c;
  const { shell, less } = rec.names;
  // ── wc-shell: local scrollback ──
  await pg.goto(`#/pane/${enc(shell)}`);
  await pg.until(`document.getElementById('term-live')?.textContent.includes('wc-A') && document.getElementById('term-history')?.textContent.length > 0`, 8000);
  await sleep(1000);
  const g0 = await pg.ev(gapJs);
  result(c, g0 <= 1, 'P10.open', `gap=${g0}px`, 'a pane opens at the bottom (gap <= 1px)');
  const { x, y } = await pg.at(TERM);

  const mark = `wc-A-live-${Date.now() % 100000}`;
  await pg.touch('touchStart', [[x, y]]);
  const before = await pg.ev(`document.getElementById('term-live').innerHTML`);
  const t0 = Date.now();
  mutate(rec, shell, ['pane', 'run', shell, `echo ${mark}`]);
  const pushed = await waitFn(() => pg.wsRecv.some((f) => f.t >= t0 && f.msg.paneId === shell && f.payload.includes(mark)), 3000);
  await sleep(300);
  const held = (await pg.ev(`document.getElementById('term-live').innerHTML`)) === before;
  await pg.touch('touchEnd', []);
  const after = await pg.until(`document.getElementById('term-live').textContent.includes(${js(mark)})`, 1000);
  result(c, !pushed.timeout && held && !after.timeout, 'P10.live-defer', `push=${!pushed.timeout},unchangedWhileDown=${held},afterLift=${after.timeout ? 'timeout' : `${after.ms}ms`}`,
    '#term-live keeps still while a finger is down; changes within 1s of lifting');

  await sleep(600);
  const n0 = await pg.ev(topLineJs);
  await pg.drag(x, y - 150, 300, 15, 16, 150);
  await sleep(800);
  const n1 = await pg.ev(topLineJs);
  result(c, n0 != null && n1 != null && n0 - n1 >= 10, 'P10.swipe', `top=${n0}->${n1}`, 'a 300px downward drag shows lines >= 10 older');

  const first = firstNum((await api(c, 'GET', `/api/panes/${enc(shell)}/read?source=recent&lines=1000&format=text`)).text);
  await pg.ev(`${TERM}.scrollTop = 0`);
  const top = await waitFn(async () => { const n = firstNum(await pg.ev(`document.getElementById('term-history').textContent`)); return n != null && first != null && n <= first && n >= first - 20 ? n : null; }, 3000);
  result(c, !top.timeout, 'P10.history-top', `historyFirst=${top.v},recentFirst=${first},in=${top.ms}ms`,
    "at the top, within 3s #term-history starts at the bridge's oldest recent line (seq 1..3000 > the 1000-line recent cap, so not literally 1)");

  await pg.ev(`${TERM}.scrollTop = 1e9`);
  await sleep(500);
  const fit = await pg.ev(fontJs);
  await pg.pinch(x, y, 50, 100);
  const pz = await pg.ev(fontJs);
  result(c, pz >= fit * 1.3 && pz <= 24, 'P10.pinch', `font=${fit}->${pz}px`, 'doubling the 2-finger distance grows the font >= 30%, to <= 24px');

  await pg.ev(`${TERM}.scrollTop = 0`);
  await sleep(400);
  await pg.tap(x, y);
  await sleep(150);
  await pg.tap(x, y);
  await sleep(1200);
  const f2 = await pg.ev(fontJs);
  const g2 = await pg.ev(gapJs);
  result(c, Math.abs(f2 - fit) <= 0.5 && g2 <= 1, 'P10.double-tap', `font=${f2}px(fit=${fit}),gap=${g2}px`, 'two still taps 150ms apart: back to the fitted font (+-0.5px) and the bottom (<= 1px)');

  await sleep(400);
  await pg.pinch(x, y, 50, 100);
  const pz2 = await pg.ev(fontJs);
  await pg.tap(x, y, 15);
  await sleep(150);
  await pg.tap(x, y, 15);
  await sleep(1200);
  const f3 = await pg.ev(fontJs);
  result(c, Math.abs(f3 - pz2) <= 0.5 && Math.abs(f3 - fit) > 0.5, 'P10.moved-tap', `font=${pz2}->${f3}px(fit=${fit})`, 'two taps that moved 15px keep the pinched font');
  await sleep(400);
  await pg.tap(x, y);
  await sleep(150);
  await pg.tap(x, y);

  // ── wc-less: app scroll (SGR wheel forwarding) ──
  await pg.goto(`#/pane/${enc(less)}`);
  await pg.until(`document.getElementById('term-live')?.textContent.includes('wc-B')`, 8000);
  await sleep(1000);
  guard(rec, less); // the gestures below make the page POST to wc-less (each request is guarded too)
  const scroll = `/api/panes/${enc(less)}/scroll`;
  const ta = Date.now();
  await pg.drag(x, y - 120, 240, 12, 30, 200);
  await sleep(700);
  const bodies = pg.posts(ta, scroll).map((q) => q.body);
  const up = bodies.filter((b) => b.direction === 'up').reduce((s, b) => s + b.steps, 0);
  const down = bodies.filter((b) => b.direction !== 'up').length;
  result(c, up >= 15 && down === 0, 'P10.app-swipe', `posts=${bodies.length},upSteps=${up},other=${down}`, "a 240px downward drag POSTs /scroll direction 'up', steps summing >= 15");

  await sleep(1500);
  // a fast flick, by the events' own times (stamped): 20px each 8ms, the lift as the last move ends. terminal.ts flings
  // off the velocity it reads from them (>= 0.4px/ms, lift within 100ms); stamped by Chrome as it delivered them, the moves
  // came 12-50ms apart and the velocity sat at 0.48-0.52, missing under a CPU's load (0.32 at 2x throttling)
  const tEnd = await pg.drag(x, y - 80, 160, 8, 8, 0, true);
  await sleep(1500);
  const late = pg.posts(tEnd + 120, scroll).length;
  result(c, late >= 1, 'P10.app-fling', `postsAfterLift=${late}`, 'a fling keeps POSTing /scroll after the finger lifts (>= 1)');

  await sleep(2500);
  await mobile(pg, false); // a PC: at the phone's 3x scale Chrome scales the wheel delta
  const w = await pg.at(TERM);
  const tw = Date.now();
  await pg.S('Input.dispatchMouseEvent', { type: 'mouseWheel', x: w.x, y: w.y, deltaX: 0, deltaY: 90 });
  await sleep(600);
  await mobile(pg, true);
  const wb = pg.posts(tw, scroll).map((q) => q.body);
  result(c, wb.length === 1 && wb[0].direction === 'down' && wb[0].steps === 3, 'P10.app-wheel', `posts=${js(wb)}`, 'a PC wheel deltaY 90 POSTs exactly {down, 3}');

  await sleep(1000);
  const tq = Date.now(); // before the tap: its POST, even its answer, can come before tapEl returns
  await pg.tapEl(`[...document.querySelectorAll('.qkey')].find((b) => b.textContent === '\\u2193')`);
  // the echo's two reads go out 120 and 500 ms after the key's POST /input is answered (terminal.ts echo), not after
  // the tap: under CPU load that answer alone takes a few hundred ms, so the window starts there. It ends 1s after it:
  // the page sees the answer and runs its timers later than CDP saw it, by as long as the renderer waits for a CPU (up
  // to ~60ms on CI's runner), and nothing else reads this pane's screen meanwhile (the 3s refresh reads only while the
  // WS is down, the scrollback only on a local scroll), so a window past the 500ms read counts no other read
  const answered = await waitFn(() => pg.resps.find((r) => r.t >= tq && r.url.includes(`/api/panes/${enc(less)}/input`)), 3000, 20);
  const tAns = answered.v?.t ?? tq;
  await waitFn(() => Date.now() >= tAns + 1100, 2000, 20);
  const reads = pg.reqs.filter((q) => q.method === 'GET' && q.t >= tAns && q.t <= tAns + 1000 && q.url.includes(`/api/panes/${enc(less)}/read`)).length;
  result(c, !answered.timeout && reads >= 2, 'P10.app-quickkey', `answered=${answered.timeout ? 'timeout' : `${tAns - tq}ms`},reads1s=${reads}`,
    "a quick key's POST /input answered within 3s, then >= 2 GET /read within 1s of the answer");
}

/** Stale responses: wc-shell's screen read, held until wc-less is on screen, must not paint wc-less's terminal. */
async function p14(c: Ctx) {
  const { pg } = c;
  const { shell, less } = c.rec.names;
  const read = `/api/panes/${enc(shell)}/read?`;
  await pg.goto(BASE);
  pg.hold = read;
  let held: any[] = [], tNav = 0, tRel = 0;
  try {
    await pg.ev(`location.hash = ${js(`#/pane/${enc(shell)}`)}`);
    const paused = await waitFn(() => pg.held.length > 0, 3000);
    if (paused.timeout) throw env("wc-shell's /read never sent");
    await pg.ev(`location.hash = ${js(`#/pane/${enc(less)}`)}`);
    tNav = Date.now();
    const onLess = await pg.until(`document.getElementById('term-live')?.textContent.includes('wc-B')`, 5000);
    if (onLess.timeout) throw env('wc-less never showed wc-B');
    // every node or text put into #term-live from here on: a stale paint overwritten between polls still shows
    await pg.ev(`(() => { window.__wcSawA = false; window.__wcMoA = new MutationObserver((recs) => { for (const r of recs) {
      const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
      if (!el?.closest('#term-live')) continue;
      if (r.type === 'characterData' ? r.target.data.includes('wc-A') : [...r.addedNodes].some((n) => n.textContent.includes('wc-A'))) window.__wcSawA = true;
    } }); window.__wcMoA.observe(document.getElementById('screen'), { childList: true, subtree: true, characterData: true }); return 1; })()`);
    tRel = Date.now();
    held = await pg.release();
  } finally {
    await pg.release();
  }
  const ids = held.map((p) => p.networkId);
  const answered = await waitFn(() => ids.every((id) => pg.resps.some((r) => r.id === id)), 2000);
  // 2s from the release: every look shows wc-less's screen and none of wc-shell's
  const seen = new Set<string>();
  for (const t0 = Date.now(); Date.now() - t0 < 2000; await sleep(100)) {
    const live: string = await pg.ev(`document.getElementById('term-live')?.textContent ?? ''`);
    seen.add(`${live.includes('wc-B') ? 'B' : '-'}${live.includes('wc-A') ? 'A' : '-'}`);
  }
  const sawA: boolean = await pg.ev('window.__wcMoA.disconnect(), window.__wcSawA');
  // the held read really carried wc-shell's screen (200, wc-A in it), or the stale path wasn't exercised
  const shellScreen = await Promise.all(ids.map(async (id) => {
    const status = pg.resps.find((r) => r.id === id)?.status;
    const body = await waitFn(async () => (await pg.S('Network.getResponseBody', { requestId: id })).body as string, 2000);
    return { status, wcA: !body.timeout && body.v.includes('wc-A') };
  }));
  const after = answered.timeout ? 'none' : `+${Math.max(...ids.map((id) => pg.resps.find((r) => r.id === id)!.t)) - tRel}ms`;
  const real = shellScreen.length >= 1 && shellScreen.every((x) => x.status === 200 && x.wcA);
  result(c, real && tRel >= tNav && !answered.timeout && !sawA && seen.size === 1 && seen.has('B-'), 'P14',
    `held=${held.length},releasedAfterNav=${tRel >= tNav}(+${tRel - tNav}ms),shellResponse=${after}[${shellScreen.map((x) => `${x.status}:${x.wcA ? 'wc-A' : 'no-wc-A'}`).join('+')}],` +
      `wcAEverPainted=${sawA},liveFor2s=${[...seen].join('+')}`,
    "wc-shell's /read (200, carrying wc-A) held until #/pane/<wc-less> shows wc-B, then released: through it and 2s on, #term-live never gets wc-A and keeps wc-B");
}

async function p12(c: Ctx) {
  const p = c.preview;
  if (!p) { result(c, false, 'P12', `ENV:no-preview.json-for-${c.port}`, 'needs a preview started by `e2e.ts preview start` (to stop/start it)'); return; }
  const { pg } = c;
  await pg.goto(`#/pane/${enc(c.rec.names.shell)}`);
  await pg.until(`document.getElementById('term-live')?.textContent.length > 0`, 8000);
  await sleep(1000);
  const banner = `document.getElementById('reconnect-banner').classList.contains('visible')`;
  try {
    const stopping = previewCtl(p, 'stop');
    const b = await pg.until(banner, 2000);
    await stopping;
    result(c, !b.timeout, 'P12.banner', `banner=${b.timeout ? 'timeout' : `${b.ms}ms`}`, 'the reconnect banner shows within 2s of stopping the preview');
    const t1 = Date.now();
    await previewCtl(p, 'start');
    const gone = await waitFn(() => pg.ev(`!(${banner})`), 16_000 - (Date.now() - t1));
    const tUp = Date.now();
    const watch = pg.wsSent.filter((f) => f.t >= t1 && /"type":"watch_/.test(f.payload)).length;
    result(c, !gone.timeout && watch >= 1, 'P12.reconnect', `bannerGone=${gone.timeout ? 'timeout' : `${tUp - t1}ms`},watchSent=${watch}`,
      'after start the banner hides within 16s and >= 1 watch_* is sent');
    const ping = await waitFn(() => pg.wsSent.some((f) => f.t >= t1 && /"type":"ping"/.test(f.payload)), 31_000);
    result(c, !ping.timeout, 'P12.ping', `ping=${ping.timeout ? 'none' : `${Date.now() - tUp}ms`}`, '>= 1 ping within 31s of reconnecting');
  } finally {
    await previewCtl(p, 'start'); // never leave the preview down (no-op when running)
  }
}

async function p13(c: Ctx) {
  const { pg } = c;
  await pg.ev(`localStorage.removeItem('herdr_token')`);
  const t = Date.now();
  await pg.S('Page.navigate', { url: `${c.base}/?token=${enc(c.token)}${BASE}` });
  const s = await pg.until(`location.search === '' && localStorage.getItem('herdr_token') === ${js(c.token)}`, 1000 - (Date.now() - t), 20);
  result(c, !s.timeout, 'P13.strip', `in=${s.timeout ? 'timeout' : `${Date.now() - t}ms`}`, "within 1s ?token= is gone from the URL and stored in localStorage");

  await pg.load(`${c.base}/?token=wc-invalid-token${BASE}`);
  const bad = await pg.until(`(() => { const s = document.querySelector('#screen-login .login-subtitle')?.textContent ?? ''; return /invalid|expired|could not/i.test(s) && s; })()`, 5000);
  result(c, !bad.timeout, 'P13.bad-token', `message=${bad.v || 'none'}`, 'an invalid token shows the token screen with a message');

  await loadApp(c, '#/settings');
  await settingsGeneral(pg);
  await pg.until(`!!document.getElementById('btn-clear-token')`, 5000);
  // the config, read in after the sheet opens, comes in above it: once it is there, the button stays where it is tapped
  const config = await pg.until(`[...document.querySelectorAll('#settings-general .settings-section-title')].some((t) => t.textContent === 'Bridge')`, 5000);
  if (config.timeout) throw env('Settings showed no config (its Bridge section) within 5s');
  const t0 = await pg.tapEl(`document.getElementById('btn-clear-token')`);
  const gone = await pg.until(`localStorage.getItem('herdr_token') === null`, 1000);
  await sleep(5000);
  const conns = pg.wsCreated.filter((t) => t >= t0).length;
  result(c, !gone.timeout && conns === 0, 'P13.signout', `tokenNull=${!gone.timeout},wsOpened5s=${conns}`, 'sign out: token null, then no WebSocket for 5s');
  await loadApp(c);
}

/** Settings' General part (Settings opens on its Desks, on the Desk on screen): its sections in sight. */
async function settingsGeneral(pg: Page): Promise<void> {
  const part = `document.querySelector('#screen-settings [data-part=general]')`;
  // its tap, until General shows: the sheet may still be sliding up, or a toast lying over it (they go after 4s)
  for (let i = 0; i < 3; i++) {
    if ((await pg.until(`!!${part}`, 5000)).timeout) break;
    await pg.uncovered(part, await pg.at(part));
    await pg.tapEl(part);
    if (!(await pg.until(`!!document.getElementById('settings-general')`, 2000)).timeout) return;
  }
  throw env(`no General in Settings: ${await pg.ev(`location.hash + ' ' + (document.getElementById('screen-settings')?.innerText.slice(0, 200) ?? '(no Settings)')`)}`);
}

async function p16(c: Ctx) {
  const { pg } = c;
  const prev = await pg.ev(`localStorage.getItem('herdr_notifications')`);
  await pg.ev(`localStorage.setItem('herdr_notifications', 'false')`);
  await pg.goto(BASE);
  await pg.goto('#/settings');
  await settingsGeneral(pg);
  await pg.until(`!!document.getElementById('toggle-notif')`, 3000);
  await pg.tapEl(`document.querySelector('.toggle')`);
  const tog = await pg.until(`localStorage.getItem('herdr_notifications') === 'true'`, 1000);
  await pg.ev(prev === null ? `localStorage.removeItem('herdr_notifications')` : `localStorage.setItem('herdr_notifications', ${js(prev)})`);
  result(c, !tog.timeout, 'P16.toggle', `stored=${!tog.timeout}`, "the notification toggle stores 'true'");

  const rows: Array<[string, string]> = await pg.ev(`[...document.querySelectorAll('.settings-row')].map((r) => [r.querySelector('.settings-row-label')?.textContent ?? '', r.querySelector('.settings-row-value')?.textContent ?? ''])`);
  const hv = rows.find(([l]) => l === 'herdr version')?.[1];
  const { herdr } = await api(c, 'GET', '/api/state');
  const want = `${herdr.version} (protocol ${herdr.protocol})`;
  result(c, hv === want, 'P16.herdr', `shown=${hv},state=${want}`, "herdr version = /api/state's '<version> (protocol <n>)'");

  if (c.build.vite) {
    // ' cache X' lands a moment after the render (caches.keys() is async)
    const re = /\(([^)]+)\) cache ([0-9a-f]{8}|-)$/;
    const text = ((await pg.until(`(() => { const t = document.getElementById('app-version')?.textContent.trim() ?? ''; return ${re}.test(t) && t; })()`, 3000)).v ||
      await pg.ev(`document.getElementById('app-version')?.textContent ?? ''`)).trim();
    const m = text.match(re);
    const cache = c.build.swName.slice(-8);
    result(c, !!m && m[1] === c.build.hash && m[2] === cache, 'P16.version', `shown=${text},index=${c.build.hash},sw=${cache}`,
      "#app-version '(BUILD) cache XXXXXXXX': BUILD = index.html's /assets/index-<hash>.js, cache = sw.js's CACHE_VERSION suffix");
  } else {
    const text = rows.find(([l]) => l === 'App version')?.[1] ?? '';
    const appBuild = (await (await fetch(`${c.base}/app.js`)).text()).match(/BUILD\s*=\s*['"]([^'"]+)['"]/)?.[1];
    result(c, text.match(/\(([^)]+)\)/)?.[1] === appBuild, 'P16.version', `legacy,shown=${text},app.js=${appBuild}`, "legacy build: the App version's (BUILD) = app.js's BUILD (no cache part before S0)");
  }
}

async function p17(c: Ctx) {
  const [h, vv] = await c.pg.ev(`[parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-height')), visualViewport.height]`);
  result(c, Math.abs(h - vv) <= 1, 'P17', `--app-height=${h},visualViewport=${vv}`, 'at 390x844 --app-height = visualViewport.height (+-1)');
  // a pinch zoom shrinks visualViewport.height, not the screen: the shell keeps its height
  await c.pg.S('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
  try {
    const z = (await c.pg.until(`visualViewport.scale === 2 && [parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-height')), visualViewport.height]`, 2000)).v;
    result(c, !!z && Math.abs(z[0] - h) <= 1, 'P17.zoom', `--app-height=${z?.[0]},visualViewport=${z?.[1]}`, 'zoomed x2, --app-height stays the unzoomed height (+-1)');
  } finally { await c.pg.S('Emulation.setPageScaleFactor', { pageScaleFactor: 1 }); }
}

/** Reports wc-less's status and waits for /api/state to show it (the agent_status push goes out with it).
 *  idle after a turn shows as done until herdr counts it seen. */
async function reportLess(c: Ctx, state: string): Promise<void> {
  const less = c.rec.names.less;
  const want = state === 'idle' ? ['idle', 'done'] : [state];
  mutate(c.rec, less, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', state, less]);
  if ((await waitFn(async () => want.includes((await paneOf(c, less))?.agent?.status), 5000, 100)).timeout) throw env(`wc-less not ${state}`);
}

/** P4-T1: notifications on and permitted, the page hidden: wc-less reported blocked -> one OS notification tagged
 *  with its pane id; opening the pane closes it. (Other agents' notifications may come and go: only this tag counts.) */
async function p4t1(c: Ctx) {
  const { pg } = c;
  const less = c.rec.names.less;
  const tagged = `navigator.serviceWorker.ready.then((r) => r.getNotifications({ tag: ${js(less)} })).then((ns) => ns.length)`;
  // a reused --profile keeps its own setting: put it back however the check ends
  const prev: string | null = await pg.ev(`localStorage.getItem('herdr_notifications')`);
  let other: { targetId: string } | null = null;
  try {
    await pg.ev(`localStorage.setItem('herdr_notifications', 'true')`);
    await pg.goto(BASE);
    other = await pg.cdp.send('Target.createTarget', { url: 'about:blank' });
    await pg.cdp.send('Target.activateTarget', { targetId: other!.targetId });
    if ((await pg.until('document.hidden', 3000)).timeout) throw env('could not hide the page');
    // The evidence for a miss (it came once in 7 runs, then not in 40): wc-less before the report (already blocked:
    // herdr sends no event), the pushes that reached the page, the page notifications the app fell back to (not in
    // getNotifications), the service worker's state, and the WebSockets opened meanwhile (a reconnect drops a push).
    const before = (await paneOf(c, less))?.agent?.status;
    await pg.ev("(() => { const N = window.__wcN ??= Notification; window.__wcPage = 0; window.Notification = class extends N { constructor(...a) { super(...a); window.__wcPage++; } }; })()");
    const t0 = Date.now();
    await reportLess(c, 'blocked');
    const n = await pg.until(`${tagged}.then((k) => k === 1)`, 10_000, 200);
    const diag = await pg.ev("navigator.serviceWorker.getRegistration().then((r) => `page=${window.__wcPage},sw=${r ? (r.active?.state ?? 'no-active') + (r.installing ? '+installing' : '') + (r.waiting ? '+waiting' : '') : 'none'},hidden=${document.hidden},perm=${Notification.permission},set=${localStorage.getItem('herdr_notifications')}`)");
    const wsNew = pg.wsCreated.filter((t) => t >= t0).length;
    const pushes = pg.wsRecv.filter((f) => f.t >= t0 && f.msg?.type === 'agent_status' && f.msg.paneId === less).map((f) => `${f.msg.from}>${f.msg.to}@${f.t - t0}ms`);
    await pg.cdp.send('Target.activateTarget', { targetId: pg.targetId });
    await pg.until('!document.hidden', 3000);
    await pg.ev(`location.hash = ${js(`#/pane/${enc(less)}`)}`);
    const z = await pg.until(`${tagged}.then((k) => k === 0)`, 2000);
    result(c, !n.timeout && !z.timeout, 'P4-T1', `notif=${ms(n)},cleared=${ms(z)},pushes=${pushes.join('+') || 'none'},before=${before},${diag},wsNew=${wsNew}`,
      'hidden page: wc-less reported blocked -> 1 OS notification tagged with its pane id within 10s; opening the pane clears it within 2s');
  } finally {
    await pg.ev("window.__wcN && (window.Notification = window.__wcN)");
    await pg.ev(prev === null ? `localStorage.removeItem('herdr_notifications')` : `localStorage.setItem('herdr_notifications', ${js(prev)})`);
    await pg.cdp.send('Target.activateTarget', { targetId: pg.targetId });
    if (other) await pg.cdp.send('Target.closeTarget', { targetId: other.targetId }).catch(() => {});
    await reportLess(c, 'idle');
    await sleep(500);
    await pg.goto(BASE);
  }
}

/** P15: wc-stop opened from #/desk/wc-o1 and stopped (⋮ → Stop agent… → Stop): back to that Desk, the pane gone. */
async function p15(c: Ctx) {
  const { pg } = c;
  const stop = c.rec.names.stop;
  const list = '#/desk/wc-o1'; // not BASE, where the checks sit: the way back is the screen it was opened over
  await pg.goto(list);
  await pg.goto(`#/pane/${enc(stop)}`);
  const menu = `document.getElementById('btn-agent-menu')`;
  await pg.until(`!!${menu}`, 5000);
  await pg.uncovered(menu, await pg.at(menu)); // its drawer in place, no toast over its header
  guard(c.rec, stop);
  await pg.tapEl(menu);
  // Mantine's menu and modal mount through a transition, a frame or so after the tap
  await pg.until(`!!document.getElementById('am-stop')`, 3000);
  await pg.tapEl(`document.getElementById('am-stop')`);
  await pg.until(`!!document.getElementById('cf-ok')`, 3000);
  const t = await pg.tapEl(`document.getElementById('cf-ok')`);
  const back = await pg.until(`location.hash === ${js(list)}`, 3000);
  const del = pg.reqs.find((q) => q.t >= t - 1000 && q.method === 'DELETE' && q.url.endsWith(`/api/panes/${enc(stop)}`));
  const gone = await waitFn(async () => !(await paneOf(c, stop)), 5000, 200);
  result(c, !back.timeout && !!del && !gone.timeout, 'P15', `back=${ms(back)}(${await pg.hash()}),delete=${!!del},paneGone=${ms(gone)}`,
    `stopping wc-stop returns to ${list} within 3s (DELETE /api/panes/<it>), and /api/state drops the pane within 5s`);
  await pg.goto(BASE);
}

/** P18: BASE's drawer of Desks (390x400), its column the phone's list of agents, under state pushes, each a rename of
 *  wc-less's tab (wc- kept), so its row changes: scrolled to 200px the column keeps its node and scrollTop, also when
 *  wc-probe's change reorders the rows; a finger down (moved 50px) holds every row until it lifts; a still tap on
 *  wc-less's row with a push arriving while the finger is down still opens it; a long press on it opens its sheet, whose
 *  first tap is taken (P18.press); a swipe left on it uncovers More, which, tapped at once, opens that sheet (P18.swipe). */
async function p18(c: Ctx) {
  const { pg, rec } = c;
  const less = rec.names.less;
  const tab = herdr(['pane', 'get', less]).pane.tab_id;
  const SC = DRAWER_LIST;
  const CARD = drawerRow(less);
  let n = 0;
  /** renames wc-less's tab; true once the page got the state frame carrying the new label */
  const push = async (): Promise<boolean> => {
    const label = `wc-less-${++n}`;
    pg.stateMark = js(label);
    pg.stateMarkT = 0;
    mutate(rec, tab, ['tab', 'rename', tab, label]);
    return !(await waitFn(() => pg.stateMarkT > 0, 5000, 5)).timeout;
  };
  await pg.S('Emulation.setDeviceMetricsOverride', { width: 390, height: 400, deviceScaleFactor: 3, mobile: true });
  try {
    await deskDrawer(c, less);
    // scrolled to 200px: a 1500px ::after at its end makes room however many agents herdr has (padding on it would grow
    // its box, and a spacer child would be a node React moves rows past)
    await pg.ev(`(() => { const st = document.createElement('style'); st.id = 'wc-pad';
      st.textContent = '[data-desk-drawer] #desk-panel::after { content: ""; display: block; height: 1500px; }'; document.head.append(st);
      const s = ${SC}; s.scrollTop = 200; window.__wcSc = s; })()`);
    await sleep(300);
    const top0 = await pg.ev(`${SC}.scrollTop`);
    const p1 = await push();
    await sleep(500);
    const [top1, same] = await pg.ev(`[${SC}.scrollTop, ${SC} === window.__wcSc]`);
    result(c, top0 === 200 && p1 && Math.abs(top1 - top0) <= 1 && same, 'P18.scroll', `push=${p1},scrollTop=${top0}->${top1},sameNode=${same}`,
      "scrolled to 200px, a state push keeps the drawer's column (same node) and its scrollTop (+-1px)");

    // a push that reorders the rows keeps it too: wc-less first (working, wc-probe idle) and just above the top edge,
    // wc-probe under it becomes working, the newest change, and moves above it. Chrome's scroll anchoring (none in
    // Safari) would scroll the column after the row it anchored on.
    const probe = rec.names.probe;
    const PROBE = drawerRow(probe);
    const before = (a: string, b: string) => `!!${a} && !!${b} && !!(${a}.compareDocumentPosition(${b}) & Node.DOCUMENT_POSITION_FOLLOWING)`;
    await reportLess(c, 'working');
    const up = await pg.until(before(CARD, PROBE), 5000);
    const top2 = await pg.ev(`(() => { const s = ${SC};
      s.scrollTop = ${CARD}.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop + 44; return s.scrollTop; })()`);
    await sleep(300);
    mutate(rec, probe, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', 'working', probe]);
    const moved = await pg.until(before(PROBE, CARD), 5000);
    await sleep(300);
    const [top3, same3] = await pg.ev(`[${SC}.scrollTop, ${SC} === window.__wcSc]`);
    await reportLess(c, 'idle');
    result(c, !up.timeout && !moved.timeout && Math.abs(top3 - top2) <= 1 && same3, 'P18.reorder', `order=${!up.timeout && !moved.timeout},scrollTop=${top2}->${top3},sameNode=${same3}`,
      "wc-less first, scrolled 44px into its row: wc-probe under it reported working moves above it within 5s, and the column keeps its node and scrollTop (+-1px)");

    // a finger down and moved 50px: a push changes nothing in the column until it lifts, then what it carried (the new
    // tab label) shows within 100ms, RAIL's response budget, so it reads as part of the lift; a list still held would
    // wait for the next push, minutes away on a quiet system. The app's part is ~2ms (~5ms at 4x CPU throttling); the
    // rest is the renderer waiting for a CPU, up to 51ms on CI's runner, which the 50ms this had sat inside.
    const p = await pg.at(CARD);
    await pg.uncovered(CARD, p);
    await pg.ev(`(() => { const s = ${SC}; window.__wcTE = 0; window.__wcShown = 0; window.__wcLabel = ''; window.__wcMut = []; window.__wcMo?.disconnect();
      window.__wcMo = new MutationObserver((rs) => { const t = performance.now(); for (const r of rs) window.__wcMut.push(t);
        if (!window.__wcShown && window.__wcLabel && ${CARD}?.textContent.includes(window.__wcLabel)) window.__wcShown = t; });
      window.__wcMo.observe(s, { subtree: true, childList: true, characterData: true, attributes: true });
      s.addEventListener('touchend', () => { window.__wcTE = performance.now(); window.__wcDown = window.__wcMut.length; }, { once: true, passive: true }); })()`);
    await pg.touch('touchStart', [[p.x, p.y]]);
    await pg.ev('window.__wcMut = []');
    for (let i = 1; i <= 5; i++) { await sleep(16); await pg.touch('touchMove', [[p.x, p.y - 10 * i]]); }
    const p2 = await push();
    await pg.ev(`window.__wcLabel = ${js(`wc-less-${n}`)}`);
    await sleep(500);
    await pg.touch('touchEnd', []);
    // counted at touchend, and shown only after it: what showed while the finger was down never passes
    const lift = await pg.until(`window.__wcShown >= window.__wcTE && window.__wcTE && { d: Math.round(window.__wcShown - window.__wcTE) }`, 1000);
    const down = await pg.ev('window.__wcDown');
    await pg.ev('window.__wcMo.disconnect()');
    const d = lift.timeout ? null : lift.v.d;
    result(c, p2 && down === 0 && d !== null && d <= 100, 'P18.touch', `push=${p2},mutationsWhileDown=${down},shownAfterLift=${d === null ? 'none' : `${d}ms`}`,
      "with a finger down (moved 50px) a push records 0 mutations in the column; its new label shows on wc-less's row within 100ms of touchend");

    // a still tap on wc-less's row with a push arriving while the finger is down: what the push changed
    // shows only after touchend, and that mustn't swallow the tap's click
    const q = await pg.at(CARD);
    await pg.uncovered(CARD, q);
    await pg.touch('touchStart', [[q.x, q.y]]);
    const tDown = Date.now();
    const p3 = await push();
    await sleep(50); // the page handles the frame (CDP saw it arrive) before the touchend
    const tUp = Date.now();
    await pg.touch('touchEnd', []);
    const menu = await pg.until(`!!${rowItem(less, 'show')}`, 1000);
    const whileDown = p3 && pg.stateMarkT >= tDown && pg.stateMarkT < tUp;
    result(c, whileDown && !menu.timeout, 'P18.tap', `push=${p3},pushAt=${pg.stateMarkT - tDown}ms,liftAt=${tUp - tDown}ms,menu=${ms(menu)}`,
      "a push arriving while a finger is down on wc-less's row: lifting it (a still tap) opens its menu within 1s");

    // a long press (700ms still) on wc-less's row: its menu's actions in a sheet, no menu; the first tap after the lift, on
    // the sheet's Open, is taken (its drawer)
    await deskDrawer(c, less);
    const r = await pg.at(CARD);
    await pg.uncovered(CARD, r);
    await pg.touch('touchStart', [[r.x, r.y]]);
    await sleep(700);
    await pg.touch('touchEnd', []);
    const sheet = `document.querySelector('[data-agent-sheet=${js(less)}]')`;
    const sheetUp = await pg.until(`!!${sheet}?.querySelector('[data-action=show]') && !!${sheet}.querySelector('[data-action=stop]')`, 2000);
    const noMenu = await pg.ev(`!document.querySelector('[data-agent-more=${js(less)}]')`);
    let opened = { ms: 0, timeout: true };
    if (!sheetUp.timeout) {
      await pg.tapEl(`${sheet}.querySelector('[data-action=show]')`);
      opened = await pg.until(`location.hash === ${js(`#/pane/${enc(less)}`)} && !${sheet}`, 2000);
    }
    result(c, !sheetUp.timeout && noMenu && !opened.timeout, 'P18.press', `sheet=${ms(sheetUp)},noMenu=${noMenu},firstTap=${ms(opened)}(${await pg.hash()})`,
      "a long press (700ms) on wc-less's row in the drawer opens its sheet (Open, Stop agent…) within 2s and no menu; the first tap " +
        "after the lift, on the sheet's Open, opens its drawer (#/pane/<it>) within 2s, the sheet gone");

    // a swipe left (140px, stamped) on wc-less's row: More under it (BASE is stopped: no Ask), tapped as soon as it stands
    // still, opens its sheet (a fling Chrome left going would take that tap: RowTouch.tsx cancels a swipe's moves)
    await deskDrawer(c, less);
    const rs = await pg.at(CARD);
    await pg.uncovered(CARD, rs);
    await pg.drag(rs.x + 60, rs.y, 0, 8, 16, 0, true, -140);
    const acts = `document.querySelector('[data-desk-drawer] [data-agent-acts=${js(less)}]')`;
    const out = await pg.until(`${acts}?.checkVisibility() && [...${acts}.querySelectorAll('button')].map((b) => b.textContent).join() === 'More'`, 2000);
    const bare = await pg.ev(`!document.querySelector('[data-agent-more=${js(less)}]') && !${sheet}`); // the swipe's lift: neither
    let more = { ms: 0, timeout: true };
    if (!out.timeout) {
      await pg.tapEl(`${acts}.querySelector('[data-action=swipe-more]')`);
      more = await pg.until(`!!${sheet}?.querySelector('[data-action=show]')`, 2000);
    }
    const noMenu2 = await pg.ev(`!document.querySelector('[data-agent-more=${js(less)}]')`);
    result(c, !out.timeout && bare && !more.timeout && noMenu2, 'P18.swipe', `out=${ms(out)},bare=${bare},sheet=${ms(more)},noMenu=${noMenu2}`,
      "a swipe left (140px) on wc-less's row in the drawer uncovers More (no Ask: a stopped Desk) within 2s, no menu or sheet; tapped as " +
        "soon as it stands still, it opens the row's sheet within 2s, and no menu");
  } finally {
    pg.stateMark = '';
    await pg.ev(`document.getElementById('wc-pad')?.remove(), 1`);
    await mobile(pg, true);
    mutate(rec, tab, ['tab', 'rename', tab, 'wc-less']);
    await pg.goto(BASE);
  }
}

/** M1: an agent's drawer over BASE (390x844), opened from its drawer of Desks: a sheet from the bottom, the Desk's top
 *  showing above it, the Desk the same node under it and back; ✕ closes it, and so does Back, without the history growing. */
async function m1(c: Ctx) {
  const { pg, rec } = c;
  const less = rec.names.less;
  const SC = `document.getElementById('screen-desk-stopped')`;
  const SHEET = `document.querySelector('.agent-drawer-content')`;
  const pane = js(`#/pane/${enc(less)}`);
  await pg.goto(BASE);
  await pg.until(`!!${SC}`, 5000);
  await pg.ev(`window.__wcSc = ${SC}, 1`);
  const cycle = async (close: () => Promise<unknown>) => {
    await deskDrawer(c, less);
    await openFromRow(c, less);
    const open = await pg.until(`location.hash === ${pane} && !!${SHEET}`, 3000);
    await sleep(400); // its slide-in
    const [sheetTop, sheetH] = await pg.ev(`(() => { const r = ${SHEET}.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; })()`);
    await close();
    const closed = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
    const [same, len] = await pg.ev(`[${SC} === window.__wcSc, history.length]`);
    return { open, closed, same, len, sheetTop, sheetH };
  };
  const a = await cycle(() => pg.tapEl(`document.getElementById('btn-drawer-close')`));
  const b = await cycle(() => pg.ev('history.back()')); // the phone's Back
  result(c, !a.open.timeout && !a.closed.timeout && a.sheetTop >= 40 && a.sheetTop <= 60 && a.sheetH === 844 && a.same,
    'M1.close', `open=${ms(a.open)},sheet=${a.sheetTop}..${a.sheetH},closed=${ms(a.closed)},sameNode=${a.same}`,
    `a tap on wc-less's row in ${BASE}'s drawer of Desks opens #/pane/<it> in a sheet from 40-60px to the bottom; ✕ closes it within 3s back to the same #screen-desk-stopped`);
  result(c, !b.open.timeout && !b.closed.timeout && b.same && b.len === a.len,
    'M1.back', `closed=${ms(b.closed)},sameNode=${b.same},history=${a.len}->${b.len}`,
    'Back closes it too (the same Desk); opening and closing again leaves history.length as it was');
}

/** M3: agents opened one after another (the user's path: a row in a Desk's drawer of Desks, then a notification's navigate, as a sidebar tap
 *  or a [yoicks] notice switches it) keep one drawer: one header, the latest's, in one history entry; one Back closes it. */
async function m3(c: Ctx) {
  const { pg, rec } = c;
  const { less, shell } = rec.names;
  const SHEET = `document.querySelector('.agent-drawer-content')`;
  const HEADS = `document.querySelectorAll('.agent-drawer .agent-drawer-head')`;
  const to = (id: string) => `navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', url: ${js(`#/pane/${enc(id)}`)} } }))`;
  await deskDrawer(c, less);
  await openFromRow(c, less);
  const open = await pg.until(`location.hash === ${js(`#/pane/${enc(less)}`)} && !!${SHEET}`, 3000);
  const len = await pg.ev('history.length');
  for (const id of [shell, less, shell, less]) {
    await pg.ev(to(id));
    await pg.until(`location.hash === ${js(`#/pane/${enc(id)}`)}`, 3000);
    await sleep(300);
  }
  const [heads, title, sheets, len1] = await pg.ev(`[${HEADS}.length, ${HEADS}[0]?.querySelector('.topbar-title')?.textContent ?? '',
    document.querySelectorAll('.agent-drawer-content').length, history.length]`);
  await pg.ev('history.back()');
  const closed = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
  result(c, !open.timeout && heads === 1 && sheets === 1 && len1 === len && !closed.timeout, 'M3.switch',
    `open=${ms(open)},heads=${heads},sheets=${sheets},title=${JSON.stringify(title)},history=${len}->${len1},closed=${ms(closed)}`,
    `from wc-less's row in ${BASE}'s drawer of Desks, 4 switches (wc-shell, wc-less, …) by a notification's navigate leave one drawer with one header and history.length as it was; one Back closes it to ${BASE}`);
}

/** M2: on a PC (1280x844) the drawer is in the middle of the main column (right of the sidebar), as Settings' dialog:
 *  min(1200px, that column less 32px a side) wide, 32px from the top and the bottom, its dimmed part right of the sidebar;
 *  Escape closes the ⋮ menu over it first, then the drawer; a click on the dimmed screen closes it too. */
async function m2(c: Ctx) {
  const { pg, rec } = c;
  const less = rec.names.less;
  const SHEET = `document.querySelector('.agent-drawer-content')`;
  const MENU = `document.getElementById('btn-agent-menu')`;
  const pane = `#/pane/${enc(less)}`;
  const click = async (x: number, y: number) => {
    for (const type of ['mousePressed', 'mouseReleased']) await pg.S('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  };
  const esc = async () => {
    for (const type of ['keyDown', 'keyUp']) await pg.S('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(300);
  };
  await mobile(pg, false);
  try {
    await pg.goto(BASE);
    await pg.goto(pane);
    const open = await pg.until(`!!${SHEET} && !!${MENU}`, 3000);
    await sleep(400);
    const [left, right, top, bottom, dim, side] = await pg.ev(`(() => { const r = ${SHEET}.getBoundingClientRect();
      return [Math.round(r.left), Math.round(r.right), Math.round(r.top), Math.round(r.bottom), Math.round(document.querySelector('.agent-drawer-overlay').getBoundingClientRect().left),
        parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')) || 0]; })()`);
    const want = Math.min(1200, 1280 - side - 64);
    result(c, !open.timeout && right - left === want && left - side === 1280 - right && top === 32 && bottom === 844 - 32 && dim === side, 'M2.wide',
      `open=${ms(open)},x=${left}..${right},y=${top}..${bottom},dimFrom=${dim},--sidebar-w=${side}`,
      `from ${BASE}, #/pane/<wc-less> opens a drawer in the middle of what is right of --sidebar-w, min(1200, that less 64) wide, 32px from the top and the bottom, dimmed from --sidebar-w`);
    const m = await pg.at(MENU);
    await click(m.x, m.y);
    const menu = await pg.until(`!!document.querySelector('[data-menu-dropdown]')`, 2000);
    await esc();
    // the menu closes on the key, its dropdown leaves after Mantine's exit transition (150ms; 170-190ms from the key,
    // idle or under load): waited for, not read at a fixed 300ms, which left ~110ms for the renderer's stalls. A menu
    // the Escape missed stays open, so it still fails.
    const gone = await pg.until(`!document.querySelector('[data-menu-dropdown]')`, 2000);
    const stayed = await pg.ev(`location.hash === ${js(pane)} && !!${SHEET}`);
    await esc();
    const closed = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
    result(c, !menu.timeout && !gone.timeout && stayed && !closed.timeout, 'M2.escape', `menu=${ms(menu)},menuGone=${ms(gone)},drawerStayed=${stayed},closed=${ms(closed)}`,
      `with ⋮'s menu open, Escape closes the menu only (its dropdown gone within 2s); Escape again closes the drawer back to ${BASE} within 3s`);
    await pg.goto(pane);
    await pg.until(`!!${SHEET}`, 3000);
    await sleep(400);
    await click(side + 16, 400);
    const outside = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
    result(c, !outside.timeout, 'M2.outside', `closed=${ms(outside)}`, `a click on the dimmed screen left of it (right of the sidebar) closes it back to ${BASE} within 3s`);
  } finally {
    await mobile(pg, true);
  }
}

/** S1: Settings in front of the screen it came from, from ⚙: at the rail's bottom, a phone's in its drawer of Desks (its
 *  topbar's square opens it), a PC's in its sidebar. Phone (390x844): on BASE it opens over the whole screen; ✕ and Back
 *  close it back to the same Desk node (its drawer shown again, the entry it was opened from), the history as it was.
 *  PC (1280, the sidebar beside it): a centered 980px dialog; Escape closes it, and so does a click outside it. */
async function s1(c: Ctx) {
  const { pg } = c;
  const SC = `document.getElementById('screen-desk-stopped')`;
  const SHEET = `document.querySelector('.settings-sheet')`;
  const GEAR = `document.querySelector('[data-desk-drawer] #desk-rail #btn-settings')`;
  await pg.goto(BASE);
  await pg.until(`!!${SC}`, 5000);
  await pg.ev(`window.__wcSc = ${SC}, 1`);
  const drawer = async (): Promise<void> => {
    if (await pg.ev(`!!${GEAR}`)) return; // shown again by the close before
    await pg.tapEl(DESKS_BTN);
    await pg.until(`!!${GEAR}`, 3000);
    await sleep(400); // its slide-in
  };
  await drawer();
  const corner = (p: { x: number; y: number }, h: number) => p.x <= 68 && p.y >= h - 60; // its center: the rail's last 44px button
  const gp = await pg.at(GEAR);
  const cycle = async (close: () => Promise<unknown>) => {
    await drawer();
    await pg.tapEl(GEAR);
    const open = await pg.until(`location.hash === '#/settings' && !!${SHEET}`, 3000);
    await sleep(400); // its slide-up
    const [top, bottom, width] = await pg.ev(`(() => { const r = ${SHEET}.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom), Math.round(r.width)]; })()`);
    await close();
    const closed = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
    const [same, len] = await pg.ev(`[${SC} === window.__wcSc, history.length]`);
    return { open, closed, top, bottom, width, same, len };
  };
  const a = await cycle(() => pg.tapEl(`document.getElementById('btn-settings-close')`));
  const b = await cycle(() => pg.ev('history.back()'));
  result(c, corner(gp, 844) && !a.open.timeout && a.top === 0 && a.bottom === 844 && a.width === 390 && !a.closed.timeout && a.same,
    'S1.phone', `gear=${Math.round(gp.x)},${Math.round(gp.y)},open=${ms(a.open)},sheet=${a.top}..${a.bottom}x${a.width},closed=${ms(a.closed)},sameNode=${a.same}`,
    `${BASE}: the ⚙ of its drawer of Desks (the rail's bottom: x<=68, y>=784) opens #/settings over the whole screen (0..844, 390 wide); ✕ closes it within 3s back to the same #screen-desk-stopped`);
  result(c, !b.open.timeout && !b.closed.timeout && b.same && b.len === a.len, 'S1.back', `closed=${ms(b.closed)},sameNode=${b.same},history=${a.len}->${b.len}`,
    'Back closes it too, the Desk as it was; opening and closing again leaves history.length as it was');
  const click = async (x: number, y: number) => {
    for (const type of ['mousePressed', 'mouseReleased']) await pg.S('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  };
  const esc = async () => { for (const type of ['keyDown', 'keyUp']) await pg.S('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); };
  await pg.goto(BASE); // its drawer, shown again by the close, closed: a PC draws none
  await mobile(pg, false);
  try {
    await pg.goto(BASE);
    const gear = `document.querySelector('#sidebar #btn-settings')`;
    await pg.until(`!!${gear}`, 3000);
    const g = await pg.at(gear);
    await click(g.x, g.y);
    const open = await pg.until(`location.hash === '#/settings' && !!${SHEET}`, 3000);
    await sleep(400);
    const [left, width] = await pg.ev(`(() => { const r = ${SHEET}.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; })()`);
    await esc();
    const escaped = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
    await click(g.x, g.y);
    await pg.until(`!!${SHEET}`, 3000);
    await sleep(400);
    await click(100, 800); // outside it (over the sidebar: a modal's backdrop covers it)
    const outside = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
    const rail = await pg.ev(`Math.round(document.getElementById('desk-rail').getBoundingClientRect().right)`);
    result(c, g.x < rail && g.y >= 844 - 60 && !open.timeout && width === 980 && Math.abs(left - (1280 - 980) / 2) <= 1 && !escaped.timeout && !outside.timeout, 'S1.wide',
      `gear=${Math.round(g.x)},${Math.round(g.y)},open=${ms(open)},x=${left}+${width},escape=${ms(escaped)},outside=${ms(outside)}`,
      "1280px: the rail's ⚙ (its bottom: x within the rail, y>=784) opens a centered 980px dialog; Escape closes it, and so does a click outside it, within 3s each");
  } finally {
    await mobile(pg, true);
  }
}

/** P6: wc-shell's composer (what reaches the shell is a comment line). On a PC Enter sends once and Shift+Enter
 *  inserts a newline; an IME composition survives a state push (a rename of wc-shell's tab, wc- kept): the same
 *  textarea, its value kept, then committed and sent once by Enter. On a phone Enter never sends. */
async function p6(c: Ctx) {
  const { pg, rec } = c;
  const shell = rec.names.shell;
  const tab = herdr(['pane', 'get', shell]).pane.tab_id;
  const TA = `document.getElementById('pane-input')`;
  const DESKTOP = `matchMedia('(hover: hover) and (pointer: fine)').matches`;
  const enter = async (modifiers = 0) => {
    const k = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers };
    await pg.S('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', unmodifiedText: '\r', ...k });
    await pg.S('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
  };
  /** empties the composer, then types text into it */
  const type = async (text: string) => { await pg.ev(`(() => { const t = ${TA}; t.value = ''; t.focus(); return 1; })()`); await pg.S('Input.insertText', { text }); };
  /** the bodies of the POST /input this pane got from t on, after a second */
  const sent = async (t: number) => { await sleep(1000); return pg.posts(t, `/api/panes/${enc(shell)}/input`).map((q) => q.body); };
  try {
    await mobile(pg, false);
    await loadApp(c, `#/pane/${enc(shell)}`); // a new document: a PC's pointer (openPage)
    if ((await pg.until(`!!${TA}`, 5000)).timeout) throw new Error('no #pane-input');
    const desk = await pg.ev(DESKTOP);
    guard(rec, shell);
    await type('# wc-p6-enter');
    let t = Date.now();
    await enter();
    const e1 = await sent(t);
    await type('# wc-p6-shift');
    t = Date.now();
    await enter(8); // Shift
    const s1 = await sent(t);
    const nl: string = await pg.ev(`${TA}.value`);

    await type('# ');
    await pg.S('Input.imeSetComposition', { text: 'にほんご', selectionStart: 4, selectionEnd: 4 });
    const v0: string = await pg.ev(`window.__wcTa = ${TA}, ${TA}.value`);
    const label = `wc-shell-${Date.now() % 100000}`;
    pg.stateMark = js(label);
    pg.stateMarkT = 0;
    mutate(rec, tab, ['tab', 'rename', tab, label]);
    const pushed = !(await waitFn(() => pg.stateMarkT > 0, 5000, 5)).timeout;
    await sleep(300);
    const [same, v1]: [boolean, string] = await pg.ev(`[${TA} === window.__wcTa, ${TA}.value]`);
    await pg.S('Input.insertText', { text: 'にほんご' }); // commits the composition
    const v2: string = await pg.ev(`${TA}.value`);
    t = Date.now();
    await enter();
    const i1 = await sent(t);

    await mobile(pg, true);
    const touch = await pg.ev(DESKTOP);
    await type('# wc-p6-touch');
    t = Date.now();
    await enter();
    const t1 = await sent(t);
    result(c, desk && js(e1) === js([{ text: '# wc-p6-enter', enter: true }]) && s1.length === 0 && nl === '# wc-p6-shift\n' &&
      pushed && same && v0 === '# にほんご' && v1 === v0 && v2 === v0 && js(i1) === js([{ text: '# にほんご', enter: true }]) && !touch && t1.length === 0,
      'P6', `pc=${desk},enter=${js(e1)},shiftEnter=${s1.length}:${js(nl)},ime:push=${pushed},sameNode=${same},value=${js(v0)}->${js(v1)}->${js(v2)},enter=${js(i1)},` +
        `phone=${!touch},enter=${t1.length}`,
      "PC: Enter -> exactly 1 POST /input {text, enter:true}; Shift+Enter -> 0 and a '\\n'; mid-IME a state push keeps the textarea (===) and its value, " +
        'insertText commits, Enter -> exactly 1 POST {text, enter:true}; phone: Enter -> 0 POSTs');
  } finally {
    pg.stateMark = '';
    await mobile(pg, true);
    mutate(rec, tab, ['tab', 'rename', tab, 'wc-shell']);
    await pg.goto(BASE);
  }
}

/** W1: the PC's sidebar: the rail of Desks and the Desk on show's column. On a PC (1280px): #sidebar left of the topbar
 *  and #screen, --sidebar-w its width (368px); a Desk on the rail per orchestrator, in /api/state's order, and BASE's
 *  column (#desk-panel) with its agents' counts (working, done, idle) adding up to its account's agents less the blocked
 *  ones (those are under its Needs you). A click on wc-less's row in BASE's column opens its menu: its first item, Open
 *  in herdr, opens it in herdr (one POST …/focus, no drawer), and its Show here opens #/pane/<it>. W1.switch: a Desk's
 *  topbar is its header, no Desk square there (a phone's opens its drawer of Desks), and a click on another Desk on the rail opens that Desk.
 *  W1.desk: that Desk's Needs you and agent counts are on its status bar exactly while there is no sidebar (1023px: no
 *  sidebar, the counts; 1024px and 1280px: the sidebar with its column, neither on a bar), and come back with a phone's
 *  width. Down to a phone's width the sidebar goes, and #screen stays the same element. */
async function w1(c: Ctx) {
  const { pg } = c;
  const less = c.rec.names.less;
  const click = async (sel: string) => {
    const p = await pg.at(sel);
    for (const type of ['mousePressed', 'mouseReleased']) await pg.S('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  };
  try {
    await mobile(pg, false);
    await loadApp(c, BASE); // a new document: a PC's pointer
    const shown = await pg.until(`!!document.getElementById('sidebar') && !document.querySelector('#sidebar a[href="#/agents"]')`, 5000);
    let rows = '';
    const g = await waitFn(async () => {
      const st = await api(c, 'GET', '/api/state');
      const orch: any[] = st.orchestrators;
      const agents = allPanes(st).filter((p) => p.agent && !orch.some((o) => o.paneId === p.paneId));
      const base = orch.find((o) => `#/desk/${enc(o.name)}` === BASE);
      const want = [orch.map((o) => o.name), agents.filter((p) => (base?.agents == null || base.agents.includes(p.paneId)) && p.agent.status !== 'blocked').length];
      const dom = await pg.ev(`[[...document.querySelectorAll('#desk-rail a.sidebar-desk')].map((a) => a.dataset.desk),
        [...document.querySelectorAll('#desk-panel [data-panel="agents"] .status-counts [data-count]')].reduce((n, e) => n + parseInt(e.textContent, 10), 0)]`);
      rows = `${js(want)}/${js(dom)}`;
      return js(dom) === js(want);
    }, 5000, 300);
    const geo = await pg.ev(`(() => { const x = (id) => Math.round(document.getElementById(id).getBoundingClientRect().x);
      return { w: Math.round(document.getElementById('sidebar').getBoundingClientRect().width), topbar: x('topbar'), screen: x('screen'),
        v: getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w').trim() }; })()`);
    const screen = await pg.ev(`window.__wcScreen = document.getElementById('screen'), 1`);
    // a click on wc-less's row in the Desk's column opens its menu: Open in herdr first, then Show here, the drawer
    const card = `document.querySelector('#desk-panel .agent-row[data-pane-id=${js(less)}]')`;
    let herdr: Awaited<ReturnType<typeof waitFn>> | null = null;
    let show: Awaited<ReturnType<typeof waitFn>> | null = null;
    if (!(await pg.until(`!!${card}`, 5000)).timeout) {
      await click(card);
      const first = (await pg.until(`document.querySelector('[data-agent-more=${js(less)}] [role=menuitem]')?.dataset.action`, 2000)).v;
      const t = Date.now();
      if (first === 'herdr') await click(rowItem(less, 'herdr'));
      herdr = await waitFn(async () => pg.posts(t, `/api/panes/${enc(less)}/focus`).length === 1
        && await pg.ev(`location.hash === ${js(BASE)} && !document.querySelector('.agent-drawer-content')`), 2000);
      await click(card);
      await pg.until(`!!${rowItem(less, 'show')}`, 2000);
      await click(rowItem(less, 'show'));
      show = await pg.until(`location.hash === ${js(`#/pane/${enc(less)}`)} && !!document.querySelector('.agent-drawer-content')`, 2000);
    }
    const orch: any[] = (await api(c, 'GET', '/api/state')).orchestrators;
    const [first, second] = orch.map((o: any) => o.name as string);
    await pg.goto(`#/desk/${enc(first)}`);
    const btn = `document.querySelector('#sidebar a[data-desk=${js(second)}]')`;
    const own = await pg.until(`!document.querySelector('#topbar #btn-desks') && !!document.querySelector('#topbar-title .desk-state')
      && (${btn}?.getBoundingClientRect().height ?? 0) > 0`, 5000);
    let switched = own;
    if (!own.timeout) {
      await click(btn);
      switched = await pg.until(`location.hash === ${js(`#/desk/${enc(second)}`)}`, 2000);
    }
    result(c, !own.timeout && !switched.timeout, 'W1.switch', `shown=${ms(own)},switched=${ms(switched)}`,
      `1280px: #/desk/<the first orchestrator>: no Desk square (#btn-desks) in #topbar, its title the Desk's state (.desk-state), and the second on the rail in #sidebar, within 5s; a click on it opens #/desk/<it> within 2s`);
    // the sidebar and its Desk column there from 1024px on, and the Desk's square (its drawer of Desks) in the topbar exactly while they aren't
    const split = `(() => { const side = !!document.getElementById('sidebar'), panel = !!document.querySelector('#sidebar #desk-panel');
      return side === (innerWidth >= 1024) && panel === side
        && panel !== !!document.querySelector('#topbar #btn-desks') && !(panel && document.querySelector('#topbar [data-action="needs"]')); })()`;
    const at: string[] = [];
    let split1 = !switched.timeout;
    for (const width of [1023, 1024, 1280]) {
      await pg.S('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: false });
      const r = await pg.until(split, 2000);
      at.push(`${width}:${ms(r)}`);
      split1 &&= !r.timeout;
    }
    await mobile(pg, true);
    const gone = await pg.until(`!document.getElementById('sidebar') && document.getElementById('screen') === window.__wcScreen`, 2000);
    const phone = await pg.until(split, 2000);
    result(c, split1 && !phone.timeout, 'W1.desk', `${at.join(',')},390:${ms(phone)}`,
      "#/desk/<the second>: at 1023px no #sidebar, its square (#btn-desks, its drawer of Desks) in #topbar; at 1024px and 1280px #sidebar with its #desk-panel, no square or Needs you in #topbar; at 390px the square again; each within 2s");
    result(c, !shown.timeout && !g.timeout && geo.w === 368 && geo.topbar === 368 && geo.screen === 368 && geo.v === '368px' && screen === 1
      && !!herdr && !herdr.timeout && !!show && !show.timeout && !gone.timeout, 'W1',
      `rail=${ms(shown)},rows=${rows}:${g.timeout ? 'mismatch' : 'ok'},width=${geo.w},topbarX=${geo.topbar},screenX=${geo.screen},--sidebar-w=${geo.v},` +
        `herdr=${herdr ? ms(herdr) : 'no card'},show=${show ? ms(show) : 'no card'},phone=${ms(gone)}`,
      "1280px: #sidebar 368px left of #topbar and #screen (--sidebar-w 368px), no link to an agents list, within 5s; a Desk on the rail per /api/state orchestrator, in order, " +
        "BASE's column's counts = its account's agents less the blocked; a click on wc-less's row in its Desk column opens its menu, whose first item, Open in herdr, POSTs …/focus once, no drawer, and whose Show here opens #/pane/<it>, within 2s each; at 390px no #sidebar and the same #screen within 2s");
  } finally {
    await mobile(pg, true);
    await loadApp(c, BASE); // a phone's document again
  }
}

/** W2: on a PC (1280px) an agent row shows no action at rest, and under the pointer its actions (Open in herdr, ⋯) in its
 *  time's and status's place: on its first line, at its right end (8px in, where a to-do item's ✓ Done and ⋯ end), the time
 *  and the status hidden meanwhile; its menu (a click on its row in BASE's Desk panel: Dashboard.tsx's AgentRow) stops it:
 *  Stop agent… turns the row into its confirm (no dialog), whose Keep sends nothing and puts the row back, and whose Stop
 *  sends one DELETE /api/panes/<it> and the pane goes, the Desk staying (no drawer).
 *  No Ask there: BASE is stopped, no orchestrator to ask. Its agent, wc-rowstop, is its own (cat in a shell report-agent'ed
 *  as claude: a process in its foreground, so its account is known and the Desk lists it), opened here and gone by its
 *  end: a row more during the other items would move theirs. */
async function w2(c: Ctx) {
  const { pg } = c;
  const rowStop = await newTab(c, c.rec.workspaces[0], 'wc-rowstop');
  if ((await waitFn(() => screen(rowStop).trim(), 15_000, 300)).timeout) throw new Error(`no shell prompt in ${rowStop}`);
  mutate(c.rec, rowStop, ['pane', 'run', rowStop, 'cat']);
  const fg = await waitFn(() => { const pi = herdr(['pane', 'process-info', '--pane', rowStop]).process_info;
    return !!pi?.foreground_process_group_id && pi.foreground_process_group_id !== pi.shell_pid; }, 10_000, 200);
  if (fg.timeout) throw new Error('wc-rowstop: cat not in the foreground');
  c.rec.reported.push(rowStop);
  save(c.rec);
  mutate(c.rec, rowStop, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', 'idle', rowStop]);
  const click = async (sel: string) => {
    const p = await pg.at(sel);
    for (const type of ['mousePressed', 'mouseReleased']) await pg.S('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  };
  const MORE = `document.querySelector('#desk-panel [data-agent-menu=${js(rowStop)}]')`;
  const STOP = `document.querySelector('[data-agent-more=${js(rowStop)}] [data-action=stop]')`;
  const dels = (t: number) => pg.reqs.filter((q) => q.t >= t && q.method === 'DELETE' && q.url.endsWith(`/api/panes/${enc(rowStop)}`)).length;
  try {
    await mobile(pg, false);
    await loadApp(c, BASE); // a new document: a PC's pointer
    const row = await pg.until(`!!${MORE}`, 5000);
    if (row.timeout) throw new Error(`no row of wc-rowstop in ${BASE}'s panel`);
    guard(c.rec, rowStop);
    // no action at rest; the pointer over the row shows them (a mouse's), on its first line at its right end, its status hidden
    const DOTS = `${MORE}.querySelector('[data-action=agent-more]')`;
    const seen = (el: string) => `!!${el}?.checkVisibility({ visibilityProperty: true })`;
    const BADGE = `${MORE}.querySelector('.status-badge')`;
    const bare = !(await pg.ev(seen(DOTS))) && await pg.ev(seen(BADGE));
    const over = await pg.at(MORE);
    await pg.S('Input.dispatchMouseEvent', { type: 'mouseMoved', x: over.x, y: over.y });
    const hover = await pg.until(`${seen(DOTS)} && !${seen(BADGE)} && (() => { const d = ${DOTS}.getBoundingClientRect(), n = ${MORE}.querySelector('.mantine-NavLink-label > span').getBoundingClientRect(),
      r = ${MORE}.getBoundingClientRect();
      return Math.abs((d.top + d.bottom) / 2 - (n.top + n.bottom) / 2) <= 2 && Math.abs(r.right - d.right - 8) <= 1; })()`, 2000);
    const t0 = Date.now();
    await click(MORE);
    const menu = await pg.until(`!!${STOP}`, 2000);
    const ask = await pg.ev(`!!document.querySelector('[data-agent-more=${js(rowStop)}] [data-action=ask]')`);
    await click(STOP);
    const ASKS = `document.querySelector('#desk-panel [data-agent-stop=${js(rowStop)}]')`;
    const confirm = await pg.until(`!!${ASKS}?.querySelector('[data-action=stop-keep]') && !${MORE} && !document.getElementById('cf-ok')`, 3000);
    await click(`${ASKS}.querySelector('[data-action=stop-keep]')`);
    const kept = await pg.until(`!!${MORE} && !${ASKS}`, 3000);
    await sleep(300);
    const cancelled = dels(t0);
    await click(MORE);
    await pg.until(`!!${STOP}`, 2000);
    await click(STOP);
    await pg.until(`!!${ASKS}?.querySelector('[data-action=stop-confirm]')`, 3000);
    const t1 = Date.now();
    await click(`${ASKS}.querySelector('[data-action=stop-confirm]')`);
    const del = await waitFn(async () => dels(t1) === 1, 3000, 100);
    const gone = await waitFn(async () => !(await paneOf(c, rowStop)), 5000, 200);
    const stayed = await pg.ev(`location.hash === ${js(BASE)} && !document.querySelector('.agent-drawer-content')`);
    result(c, bare && !hover.timeout && !menu.timeout && !ask && !confirm.timeout && !kept.timeout && cancelled === 0 && !del.timeout && !gone.timeout && stayed, 'W2',
      `bare=${bare},hover=${ms(hover)},menu=${ms(menu)},ask=${ask},confirm=${ms(confirm)},kept=${ms(kept)},cancelDeletes=${cancelled},delete=${ms(del)},paneGone=${ms(gone)},stayed=${stayed}`,
      `1280px: wc-rowstop's row in ${BASE}'s panel shows no ⋯ until the pointer is over it, its status shown; then within 2s ⋯ centred on its first line (±2px), its right end 8px in from the row's (±1px), the status hidden; it opens its menu, with Stop agent… (no Ask: a stopped Desk); that turns the row into its confirm within 3s, no dialog: Keep sends no DELETE and the row is back within 3s, Stop sends one DELETE /api/panes/<it> within 3s, /api/state drops the pane within 5s, ${BASE} stays with no drawer`);
  } finally {
    await mobile(pg, true);
    await loadApp(c, BASE); // a phone's document again
  }
}

/** A blocked agent for wc-h1's Desk (W3, W4): `label`, cat in a shell under `lines` printed, run in wc-h1's Claude account (so
 *  its Desk lists it) and report-agent'ed as claude, blocked. No transcript of it: its /question says none. */
async function askPane(c: Ctx, label: string, lines: string[]): Promise<string> {
  const ask = await newTab(c, c.rec.workspaces[0], label);
  if ((await waitFn(() => screen(ask).trim(), 15_000, 300)).timeout) throw new Error(`no shell prompt in ${ask}`);
  const file = path.join(WORK, `${label}.txt`);
  const account = path.join(E2E_ROOT, 'fake-claude'); // wc-h1's CLAUDE_CONFIG_DIR (setup's preview)
  if (/['\\]/.test(file + account)) throw env(`E2E_ROOT must not contain ' or \\: ${E2E_ROOT}`);
  fs.writeFileSync(file, lines.join('\n'));
  mutate(c.rec, ask, ['pane', 'run', ask, `clear; cat '${file}'; CLAUDE_CONFIG_DIR='${account}' cat`]);
  const mark = lines.find((l) => l.includes(label))!;
  const fg = await waitFn(() => { const pi = herdr(['pane', 'process-info', '--pane', ask]).process_info;
    return !!pi?.foreground_process_group_id && pi.foreground_process_group_id !== pi.shell_pid && screen(ask).includes(mark); }, 10_000, 200);
  if (fg.timeout) throw new Error(`${label}: cat not in the foreground under its screen`);
  c.rec.reported.push(ask);
  save(c.rec);
  mutate(c.rec, ask, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', 'blocked', ask]);
  return ask;
}
const cardOf = (paneId: string) => `document.querySelector('#chat-log [data-question-card=${js(paneId)}]')`;

/** W3: on a PC (1280px), a blocked agent of a running Desk (wc-h1) with no notice of it in its chat and no question in a
 *  transcript, its screen a permission as Claude Code draws one: its card at the chat's end, read off its screen
 *  (ui/QuestionCard.tsx: its /question read, none, then its screen), always open: the prompt and every answer; its row's
 *  Answer… in the Desk's column brings the chat to it, marked, its first answer focused (nav.ts's answerAgent); a click on
 *  Yes sends one POST /api/panes/<it>/answer of its digit and the prompt's identity, which the bridge checks against the
 *  screen (200), and the card says what was answered; reported working, the card goes. */
async function w3(c: Ctx) {
  const { pg } = c;
  await hlUp(c, 'wc-h1');
  const ask = await askPane(c, 'wc-ask', ['─'.repeat(40), ' Bash command', ' wc-ask: list the files', '╌'.repeat(40), ' ls -l', '╌'.repeat(40),
    ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and always allow ls -l in this project', '   3. No', '', ' Esc to cancel · Tab to amend', '']);
  const CARD = cardOf(ask);
  const click = async (sel: string) => {
    const p = await pg.at(sel);
    for (const type of ['mousePressed', 'mouseReleased']) await pg.S('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  };
  try {
    await mobile(pg, false);
    const t0 = Date.now();
    await loadApp(c, '#/desk/wc-h1'); // a new document: a PC's pointer
    const shown = await pg.until(`!!${CARD}?.textContent.includes('Do you want to proceed?')`, 15_000);
    const labels: string[] = shown.timeout ? [] : await pg.ev(`[...${CARD}.querySelectorAll('.ask-opt-label')].map((e) => e.textContent)`);
    const open = !shown.timeout && !(await pg.ev(`!!${CARD}.querySelector('[data-action=question-open]')`));
    const asked = pg.reqs.some((q) => q.t >= t0 && q.method === 'GET' && q.url.endsWith(`/api/panes/${enc(ask)}/question`));
    // its row in the Desk's column, the chat scrolled away from the card: Answer… brings the chat to it (its top at the chat's,
    // or the chat at its end if too short for that), marks it, and on a PC gives its first answer the focus
    const ROW = `document.querySelector('#desk-panel [data-row-prompt=${js(ask)}] [data-action=answer]')`;
    const entry = await pg.until(`!!${ROW}`, 15_000);
    await pg.ev(`document.querySelector('#chat-log').scrollTop = 0`);
    if (!entry.timeout) await click(ROW);
    const lit = await pg.until(`!!${CARD}?.hasAttribute('data-highlight')`, 3000);
    const placed: { off: number; end: number; focus: boolean } = await pg.ev(`(() => { const log = document.querySelector('#chat-log'), c = ${CARD};
      return { off: Math.round(c.getBoundingClientRect().top - log.getBoundingClientRect().top), end: Math.round(log.scrollHeight - log.clientHeight - log.scrollTop),
        focus: document.activeElement === c.querySelector('.ask-opt') }; })()`);
    const reached = Math.abs(placed.off) <= 2 || (placed.end <= 1 && placed.off > 0);
    guard(c.rec, ask);
    const t1 = Date.now();
    if (!shown.timeout) await click(`${CARD}.querySelector('[data-answer="1"]')`);
    const said = await pg.until(`${CARD}?.querySelector('[data-sent]')?.textContent === '✓ You answered Yes'`, 5000);
    const res = await waitFn(() => pg.resps.find((r) => r.t >= t1 && r.url.endsWith(`/api/panes/${enc(ask)}/answer`)), 5000, 50);
    await sleep(500);
    const bodies = pg.posts(t1, `/api/panes/${enc(ask)}/answer`).map((q) => q.body);
    const sent = bodies.length === 1 && bodies[0].press === '1' && typeof bodies[0].prompt === 'string' && bodies[0].prompt.includes('Do you want to proceed');
    const status = res.timeout ? 0 : res.v!.status;
    mutate(c.rec, ask, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', 'working', ask]);
    const gone = await pg.until(`!${CARD}`, 5000);
    result(c, !shown.timeout && js(labels) === js(['Yes', 'Yes, and always allow ls -l in this project', 'No']) && open && asked && !entry.timeout && !lit.timeout && reached && placed.focus
      && !said.timeout && sent && status === 200 && !gone.timeout, 'W3',
      `shown=${ms(shown)},answers=${labels.join('|')},open=${open},questionRead=${asked},row=${ms(entry)},lit=${ms(lit)},placed=${js(placed)},said=${ms(said)},posts=${js(bodies.map((b) => b.press))},status=${status},gone=${ms(gone)}`,
      `1280px: wc-ask (wc-h1's account) reported blocked on a permission, no transcript -> its card at the end of wc-h1's chat within 15s (its /question read first), open, answers Yes | Yes, and always allow… | No; its row's Answer… in the Desk's column (within 15s), the chat at its top -> the card marked within 3s, its top at the chat's (±2px; or the chat at its end, the card below its top), its first answer focused; a click on Yes -> exactly 1 POST /answer {press:'1', prompt: the prompt's identity}, 200, "✓ You answered Yes" within 5s; reported working -> the card gone within 5s`);
  } finally {
    await mobile(pg, true);
    await loadApp(c, BASE); // a phone's document again
    try { mutate(c.rec, ask, ['pane', 'close', ask]); } catch (e) { console.log(`WARN W3: ${(e as Error).message}`); } // teardown retries what is left
  }
}

/** W4: on a phone (390x844), the card of a blocked agent's questions (wc-h1's account; its /question answered here with three
 *  made-up questions, CDP's Fetch: a fake agent has no transcript of its own) at the end of wc-h1's chat: its row's Answer… in
 *  the drawer of Desks closes the drawer and opens the card with its head at the chat's top, marked; Type something tapped right over the foot (stuck to the chat's bottom) opens its field under
 *  the foot, which comes up between the two, focused, and stays there as it is typed in; a finger scrolling the card down past
 *  its top, the head stays at the chat's top and the foot in view (at the chat's bottom while the card runs past it). */
async function w4(c: Ctx) {
  const { pg } = c;
  await hlUp(c, 'wc-h1');
  const ask = await askPane(c, 'wc-ask4', ['wc-ask4 waits on its questions', '']);
  // AskUserQuestion's most (four), each said at length: the card is taller than the chat
  const opts = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `Option ${i + 1}`,
    description: `What option ${i + 1} would do, said at the length a model often says it: what it changes, what it leaves as it is, and what to look at after it` }));
  pg.fakes.set(`/api/panes/${enc(ask)}/question`, { id: 'toolu_e2e', questions: [
    { question: 'wc-ask4: which one first?', header: 'First', multiSelect: false, options: opts(4) },
    { question: 'wc-ask4: which ones?', header: 'Which', multiSelect: true, options: opts(3) },
    { question: 'wc-ask4: when?', header: 'When', multiSelect: false, options: opts(2) }] });
  const CARD = cardOf(ask);
  // where the chat, the card's head and foot and `el` are on screen (top, bottom)
  const at = (el: string) => pg.ev(`(() => { const r = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom)]; };
    const c = ${CARD}; return { log: r(document.querySelector('#chat-log')), head: r(c.querySelector('[data-card-head]')), foot: r(c.querySelector('[data-card-foot]')), el: r(${el}) }; })()`);
  const OWN = `${CARD}.querySelector('[data-action=question-own]')`;
  try {
    await loadApp(c, '#/desk/wc-h1');
    const shown = await pg.until(`!!${CARD}?.querySelector('[data-action=question-open]')`, 15_000);
    // from its row in the drawer of Desks: Answer… closes the drawer, opens the card and marks it
    const ROW = `document.querySelector('[data-desk-drawer] [data-row-prompt=${js(ask)}] [data-action=answer]')`;
    if (!shown.timeout) await pg.tapEl(DESKS_BTN);
    const entry = await pg.until(`!!${ROW}`, 5000);
    if (!entry.timeout) { await sleep(300); await pg.tapEl(ROW); } // its slide-in: a tap lands where the row ends up
    const opened = await pg.until(`!!${CARD}?.querySelector('[data-card-head]')`, 3000);
    const lit = !opened.timeout && await pg.ev(`!!${CARD}.hasAttribute('data-highlight')`);
    const closed = await pg.until(`!document.querySelector('[data-desk-drawer]')`, 3000);
    await sleep(300);
    const first = opened.timeout ? null : await at(`${CARD}.querySelector('.ask-opt')`);
    // Type something right over the foot (stuck to the chat's bottom), tapped where it is: its field opens under the foot
    await pg.ev(`(() => { const log = document.querySelector('#chat-log'), c = ${CARD};
      log.scrollTop += ${OWN}.getBoundingClientRect().bottom - c.querySelector('[data-card-foot]').getBoundingClientRect().top + 4; })()`);
    await sleep(300);
    const own = opened.timeout ? null : await at(OWN);
    if (own) await pg.tap(195, Math.round((own.el[0] + own.el[1]) / 2));
    const focused = await pg.until(`document.activeElement?.tagName === 'TEXTAREA' && !!${CARD}?.contains(document.activeElement)`, 3000);
    await sleep(500);
    const field = focused.timeout ? null : await at('document.activeElement');
    if (!focused.timeout) await pg.S('Input.insertText', { text: 'something of my own, long enough to take a second line in the field as it is typed' });
    await sleep(500);
    const typed = focused.timeout ? null : await at('document.activeElement');
    // then a finger scrolls it down, past its top, held still at the end (no fling)
    if (first) await pg.drag(195, 600, -160, 10, 16, 300);
    await sleep(300);
    const down = opened.timeout ? null : await at(CARD);
    const near = (a: number, b: number) => Math.abs(a - b) <= 2;
      // the head at the chat's top, the foot in view under it (at the chat's bottom, or where it sits once the card's end is in view)
    const stuck = (g: any) => !!g && near(g.head[0], g.log[0]) && g.foot[0] >= g.head[1] && g.foot[1] <= g.log[1] + 1;
    const between = (g: any) => !!g && g.el[0] >= g.head[1] - 1 && g.el[1] <= g.foot[0] + 1;
    result(c, !shown.timeout && !entry.timeout && !opened.timeout && lit && !closed.timeout && !!first && near(first.head[0], first.log[0]) && !!down && down.el[0] < down.log[0] - 100 && stuck(down) && !!own && own.el[1] <= own.foot[0] && near(own.foot[1], own.log[1])
      && !focused.timeout && stuck(field) && between(field) && stuck(typed) && between(typed), 'W4',
      `shown=${ms(shown)},row=${ms(entry)},opened=${ms(opened)},lit=${lit},drawerClosed=${ms(closed)},first=${js(first)},own=${js(own)},focused=${ms(focused)},field=${js(field)},typed=${js(typed)},down=${js(down)}`,
      `390x844: wc-ask4's card (3 questions, faked) at the end of wc-h1's chat within 15s; its row's Answer… in the drawer of Desks (within 5s) -> the card open within 3s and marked, the drawer gone within 3s, the head's top at the chat's (±2px); Type something brought to just over the foot (at the chat's bottom) and tapped -> its field (under the foot) focused within 3s, between the head and the foot, the head at the chat's top, and so after typing; then a finger scrolls it down, its top >100px above the chat's: the head at the chat's top (±2px), the foot in view under it`);
  } finally {
    pg.fakes.delete(`/api/panes/${enc(ask)}/question`);
    await loadApp(c, BASE);
    try { mutate(c.rec, ask, ['pane', 'close', ask]); } catch (e) { console.log(`WARN W4: ${(e as Error).message}`); } // teardown retries what is left
  }
}


/** P19: wc-shell's quick keys: Esc POSTs exactly {keys:['esc']}, 1 exactly {text:'1'}. */
async function p19(c: Ctx) {
  const { pg, rec } = c;
  const shell = rec.names.shell;
  await pg.goto(`#/pane/${enc(shell)}`);
  if ((await pg.until(`document.querySelectorAll('.qkey').length === 12`, 5000)).timeout) throw new Error('no 12 .qkey');
  guard(rec, shell);
  let ok = true;
  const got: string[] = [];
  for (const [label, want] of [['Esc', { keys: ['esc'] }], ['1', { text: '1' }]] as const) {
    const p = await pg.at(`[...document.querySelectorAll('.qkey')].find((b) => b.textContent === ${js(label)})`);
    const t = Date.now();
    await pg.tap(p.x, p.y);
    await sleep(1000);
    const bodies = pg.posts(t, `/api/panes/${enc(shell)}/input`).map((q) => q.body);
    ok &&= bodies.length === 1 && js(bodies[0]) === js(want);
    got.push(`${label}=${js(bodies)}`);
  }
  result(c, ok, 'P19', got.join(','), "on wc-shell: Esc -> exactly 1 POST /input {keys:['esc']}; 1 -> exactly 1 {text:'1'}");
  await pg.goto(BASE);
}

/** P20: a phone's drawer of Desks on a narrow phone (320x700): its topbar's square opens it from the left, 88% of the
 *  screen wide (282px), the whole height; a Desk picked on its rail is shown under it (#/desk/<it>), the drawer staying
 *  open on that Desk's column and on its one history entry (the popstate Chrome fires at once for the fragment's
 *  navigation doesn't close it); ✕ then closes it there, and Back goes to the Desk before. */
async function p20(c: Ctx) {
  const { pg } = c;
  const names: string[] = (await api(c, 'GET', '/api/state')).orchestrators.map((o: any) => o.name);
  if (names.length < 2) {
    result(c, true, 'P20', `n/a(${names.length} Desk)`, 'needs two or more orchestrators configured');
    return;
  }
  const [from, to] = names;
  const DRAWER = `document.querySelector('.desk-drawer-content')`;
  const pick = `document.querySelector('[data-desk-drawer] #desk-rail a[data-desk=${js(to)}]')`;
  const on = `document.querySelector('[data-desk-drawer] #desk-rail [aria-current="page"]')?.dataset.desk`;
  let got = '', ok = false;
  try {
    await pg.S('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 3, mobile: true });
    await pg.goto(`#/desk/${enc(from)}`);
    if ((await pg.until(`!!${DESKS_BTN}`, 3000)).timeout) throw new Error(`no Desk square in #/desk/${from}'s topbar`);
    await pg.tapEl(DESKS_BTN);
    const open = await pg.until(`!!${DRAWER} && !!${pick} && ${on} === ${js(from)}`, 3000);
    await sleep(400); // its slide-in
    const [left, width, height, len] = await pg.ev(`(() => { const r = ${DRAWER}.getBoundingClientRect();
      return [Math.round(r.left), Math.round(r.width), Math.round(r.height), history.length]; })()`);
    await pg.tapEl(pick);
    const moved = await pg.until(`location.hash === ${js(`#/desk/${enc(to)}`)} && ${on} === ${js(to)}`, 3000);
    await sleep(400); // a close would have run by now
    const [still, len1, marked] = await pg.ev(`[!!${DRAWER}, history.length, typeof history.state?.deskDrawer === 'number']`);
    await pg.tapEl(`document.getElementById('btn-desk-drawer-close')`);
    const closed = await pg.until(`!${DRAWER} && location.hash === ${js(`#/desk/${enc(to)}`)} && history.state?.deskDrawer === undefined`, 3000);
    await pg.ev('history.back()');
    const back = await pg.until(`location.hash === ${js(`#/desk/${enc(from)}`)}`, 3000);
    ok = !open.timeout && left === 0 && Math.abs(width - 282) <= 1 && height === 700 && !moved.timeout && still && marked && len1 === len
      && !closed.timeout && !back.timeout;
    got = `open=${ms(open)},drawer=${left}+${width}x${height},moved=${ms(moved)},open=${still},entry=${marked}:${len}->${len1},closed=${ms(closed)},back=${ms(back)}`;
  } finally {
    await mobile(pg, true);
    await pg.goto(BASE);
  }
  result(c, ok, 'P20', got,
    `320px: #/desk/<the first>: its topbar's square opens its drawer of Desks within 3s, from the left, 282px wide (88%), 700px tall; a tap on the second on its rail opens #/desk/<it> within 3s, ` +
      "the drawer still open on its column, on the same history entry (its mark, no new one); ✕ closes it there (no mark left) within 3s, and Back opens #/desk/<the first> within 3s");
}

// ── the headless orchestrators: wc-h1 on the fake claude (H1-H13), the real wc-h2 (H-T2) ──

const hlView = async (c: Ctx, name: string): Promise<any> => (await api(c, 'GET', '/api/state')).orchestrators.find((o: any) => o.name === name);
const hlStatus = async (c: Ctx, name: string): Promise<string | undefined> => (await hlView(c, name))?.headless?.status;
const hlTranscript = (c: Ctx, name: string): Promise<any> => api(c, 'GET', `/api/panes/${enc(`hl:${name}`)}/transcript`);
const CHAT = `(document.getElementById('chat-log')?.textContent ?? '')`;

/** Where its transcript ends now, for hlItemsSince: the bridge serves only the tail (300 items) whole. */
async function hlMark(c: Ctx, name: string): Promise<{ session?: string; cursor: number }> {
  const t = await hlTranscript(c, name);
  return { session: t.available ? t.sessionId : undefined, cursor: t.cursor ?? 0 };
}

/** Its transcript's items past `mark` (all of the tail when its session changed or had none yet). */
async function hlItemsSince(c: Ctx, name: string, mark: { session?: string; cursor: number }): Promise<any[]> {
  const q = mark.session ? `?session=${enc(mark.session)}&after=${mark.cursor}` : '';
  return (await api(c, 'GET', `/api/panes/${enc(`hl:${name}`)}/transcript${q}`)).items ?? [];
}

const H_HINT = 'preview start --fake-claude DIR/claude (go build -o DIR/claude ./tools/fakeclaude), with $E2E_ROOT/.envrc for wc-h2';

/** `name` runs (started when it isn't), recorded so that the run's teardown stops it. */
async function hlUp(c: Ctx, name: string): Promise<void> {
  const o = await hlView(c, name);
  if (!o) throw env(`no ${name} on this preview: ${H_HINT}`);
  c.rec.names[name] = `hl:${name}`;
  save(c.rec);
  if (!o.paneId) await api(c, 'POST', `/api/orchestrators/${name}/start`);
  if ((await waitFn(async () => ['idle', 'done'].includes((await hlStatus(c, name)) ?? ''), 30_000, 200)).timeout) throw env(`${name} not running`);
}

/** Its running Desk on screen, its chat loaded (a baseline taken now is the transcript's). */
async function hlDesk(c: Ctx, name: string): Promise<void> {
  await hlUp(c, name);
  await c.pg.goto(`#/desk/${name}`);
  if ((await c.pg.until(`document.getElementById('chat-log')?.children.length > 0 && !!document.getElementById('pane-input')`, 5000)).timeout) throw env(`${name}'s running Desk not shown`);
}

/** Types `text` into the Desk's composer and taps Send. */
async function compose(c: Ctx, text: string): Promise<number> {
  await c.pg.ev(`(() => { const t = document.getElementById('pane-input'); t.value = ${js(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  return c.pg.tapEl(`document.getElementById('btn-send-enter')`);
}

/** H1: its stopped Desk's Start runs it. A fresh session first (Clear, then Stop): each run's alerts go out again. */
async function h1(c: Ctx) {
  const { pg } = c;
  await hlUp(c, 'wc-h1');
  await api(c, 'POST', '/api/orchestrators/wc-h1/clear');
  await api(c, 'POST', '/api/orchestrators/wc-h1/stop');
  await pg.goto('#/desk/wc-h1');
  const stopped = await pg.until(`!!document.querySelector('#screen-desk-stopped #btn-desk-start')`, 3000);
  const t0 = await pg.tapEl(`document.getElementById('btn-desk-start')`);
  const idle = await waitFn(async () => (await hlStatus(c, 'wc-h1')) === 'idle', 5000, 100);
  const desk = await pg.until(`!!document.getElementById('chat-log') && ${CHAT} === 'No messages yet.'`, 3000);
  result(c, !stopped.timeout && !idle.timeout && !desk.timeout, 'H1', `stopped=${ms(stopped)},idle=${idle.timeout ? 'timeout' : `${Date.now() - t0}ms`},desk=${ms(desk)}`,
    "wc-h1's stopped Desk: Start -> idle within 5s (/api/state), then its running Desk with an empty chat (a fresh session)");
}

/** H6: the version it runs isn't the verified one: a warning line, which offers nothing to do. */
async function h6(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const row = `document.querySelector('.desk-warning[data-kind="version"]')`;
  const r = await pg.until(`${row}?.textContent.includes('0.0.0-e2e') && !${row}.querySelector('button')`, 3000);
  result(c, !r.timeout, 'H6', `warning=${ms(r)}`, "Claude Code 0.0.0-e2e: a version warning line on wc-h1's Desk within 3s, with no button");
}

/** H2: a message from the Desk: working, then done (finishing on another screen), its reply in the chat; seen there, idle. */
async function h2(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const n0 = await pg.ev(`document.querySelectorAll('#chat-log .chat-assistant').length`);
  await compose(c, 'slow 3');
  const working = await waitFn(async () => (await hlStatus(c, 'wc-h1')) === 'working', 3000, 100);
  await pg.goto(BASE); // finishing while another screen is shown
  const done = await waitFn(async () => (await hlStatus(c, 'wc-h1')) === 'done', 10_000, 200);
  await pg.goto('#/desk/wc-h1');
  const reply = await pg.until(`document.querySelectorAll('#chat-log .chat-assistant').length > ${n0} && ${CHAT}.includes('echo: slow 3')`, 5000);
  // its dot on the rail of its drawer of Desks, opened once the reply is in
  if (!reply.timeout && !(await pg.until(`!!${DESKS_BTN}`, 3000)).timeout) await pg.tapEl(DESKS_BTN);
  const dot = `document.querySelector('[data-desk-drawer] #desk-rail a[data-desk="wc-h1"] .status-dot')?.dataset.status`;
  const seen = await pg.until(`${dot} === 'idle'`, 3000);
  const api0 = await hlStatus(c, 'wc-h1');
  result(c, !working.timeout && !done.timeout && !reply.timeout && !seen.timeout && api0 === 'done', 'H2',
    `working=${ms(working)},done=${ms(done)},reply=${ms(reply)},dot=${seen.v ? 'idle' : await pg.ev(dot)},api=${api0}`,
    "Send 'slow 3' on wc-h1's Desk: working within 3s, done within 10s (on #/desk/wc-o2); back on its Desk the reply, and its dot on the rail of its drawer of Desks idle (seen) while /api/state still says done");
  await pg.goto(BASE);
}

/** H3: its question in the answer panel: a tap answers it (the fake's tool_result has the answer); the old id is 409. */
async function h3(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const mark = await hlMark(c, 'wc-h1'); // a resumed session may hold an earlier answer: one past here
  await compose(c, 'ask');
  const panel = await pg.until(`[...document.querySelectorAll('#headless-prompt .ask-opt:not(.ask-extra)')].map((b) => b.textContent).join('|') === '1applered|2cherry'`, 5000);
  const id = (await hlView(c, 'wc-h1'))?.headless?.pending?.id;
  await pg.tapEl(`document.querySelectorAll('#headless-prompt .ask-opt:not(.ask-extra)')[1]`);
  const answered = await waitFn(async () => (await hlItemsSince(c, 'wc-h1', mark)).some((i: any) => i.kind === 'tool_result' && i.text.includes('"Which fruit?":"cherry"')), 5000, 200);
  const gone = await pg.until(`!document.getElementById('headless-prompt')`, 3000);
  let stale = 0;
  await api(c, 'POST', '/api/orchestrators/wc-h1/answer', { id: id ?? 'none', answers: { 'Which fruit?': 'apple' } }).catch((e) => { stale = /: 409 /.test(e.message) ? 409 : -1; });
  result(c, !panel.timeout && !answered.timeout && !gone.timeout && stale === 409, 'H3', `panel=${ms(panel)},answer=${ms(answered)},gone=${ms(gone)},oldId=${stale}`,
    "'ask': the panel shows apple/cherry within 5s; tapping cherry puts {\"Which fruit?\":\"cherry\"} in the fake's tool_result within 5s and the panel goes; the old id answers 409");
}

/** H10: Chat about this has a field of its own in the question's panel. A draft typed in the composer before the
 *  question came stays in it, locked, while the message about the question is written and sent from that field (its
 *  Send in view with it), and is there to go on with once the question is gone. */
async function h10(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const INPUT = `document.getElementById('pane-input')`, FIELD = `document.getElementById('headless-prompt-chat-text')`;
  const SEND = `document.getElementById('headless-prompt-chat-send')`;
  // as typing does (the panel's field is React's: the native setter, so it sees the change)
  const type = (el: string, text: string) => pg.ev(`(() => { const t = ${el}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${js(text)});
    t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const draft = `wc-h10 draft ${Date.now() % 100000}`, about = `why cherry ${Date.now() % 100000}`;
  await type(INPUT, draft); // typed, not sent
  await api(c, 'POST', '/api/orchestrators/wc-h1/send', { text: 'ask' }); // its question comes meanwhile (sent from elsewhere)
  const panel = await pg.until(`!!document.getElementById('headless-prompt-chat') && ${INPUT}.disabled`, 5000);
  await pg.tapEl(`document.getElementById('headless-prompt-chat')`);
  const field = await pg.until(`document.activeElement === ${FIELD} && !!${FIELD}?.closest('#headless-prompt')`, 3000);
  await type(FIELD, about);
  // the field and its Send, wholly inside the panel's box (it scrolls)
  const IN_VIEW = `(() => { const p = document.getElementById('headless-prompt').getBoundingClientRect(), f = ${FIELD}.getBoundingClientRect(), s = ${SEND}.getBoundingClientRect();
    return f.top >= p.top - 1 && f.bottom <= p.bottom + 1 && s.top >= p.top - 1 && s.bottom <= p.bottom + 1; })()`;
  const inView = await pg.ev(IN_VIEW);
  // the keyboard up: less room, the panel shrinks with it
  await pg.S('Emulation.setDeviceMetricsOverride', { width: 390, height: 400, deviceScaleFactor: 3, mobile: true });
  const small = await pg.until(`document.getElementById('headless-prompt').clientHeight <= 161 && ${IN_VIEW}`, 3000);
  await mobile(pg, true);
  const during = await pg.ev(`${INPUT}.value`);
  await pg.tapEl(SEND);
  const read = await pg.until(`${CHAT}.includes(${js(`echo: ${about}`)})`, 8000);
  const gone = await pg.until(`!document.getElementById('headless-prompt') && !${INPUT}.disabled`, 5000);
  const after = await pg.ev(`${INPUT}.value`);
  await type(INPUT, ''); // no draft left behind
  result(c, !panel.timeout && !field.timeout && inView && !small.timeout && during === draft && !read.timeout && !gone.timeout && after === draft, 'H10',
    `panel=${ms(panel)},field=${ms(field)},inView=${inView},at400=${ms(small)},during=${during === draft ? 'kept' : js(during)},read=${ms(read)},gone=${ms(gone)},after=${after === draft ? 'kept' : js(after)}`,
    "a draft in wc-h1's composer, then 'ask' (sent by the API): Chat about this opens a focused field in the panel within 3s, it and its Send in view, also at 390x400 (the keyboard up) within 3s; the composer keeps the draft, locked; the message sent from the field is echoed within 8s, the panel goes, and the composer has the draft, unlocked");
}

/** H13: several questions ('ask 3': Fruit, Size, and Toppings, a multiSelect): an earlier one is gone back to and
 *  changed before anything is sent. Back shows the first as it was answered, and another option replaces it; the
 *  steps mark the answered ones and take a keyboard's ←; the last one's Send has the changed answer.
 *  H13.long: the steps' row with the most it gets, four questions with headers of twelve full-width characters. */
async function h13(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const mark = await hlMark(c, 'wc-h1');
  await compose(c, 'ask 3');
  const OPT = (i: number) => `document.querySelectorAll('#headless-prompt .ask-opt:not(.ask-extra)')[${i}]`;
  const ON = (i: number) => `${OPT(i)}?.getAttribute('aria-pressed') === 'true'`;
  const Q = `document.querySelector('#headless-prompt .chat-prompt-q')?.textContent`;
  const STEP = `document.querySelector('#headless-prompt-steps input:checked')`;
  // per step: > the one shown, + answered, x not to be gone to
  const STEPS = `[...document.querySelectorAll('#headless-prompt-steps input')].map((s) => (s.checked ? '>' : '') + (s.labels[0].querySelector('[data-answered]') ? '+' : '') + (s.disabled ? 'x' : '')).join(' ')`;
  const BTN = (id: string) => `document.getElementById('headless-prompt-${id}')`;
  const first = await pg.until(`${Q} === 'Which fruit?' && ${STEPS} === '> x x' && !${BTN('back')} && !${BTN('next')}`, 5000);
  await pg.tapEl(OPT(1)); // cherry
  const second = await pg.until(`${Q} === 'Size?' && ${STEPS} === '+ > x' && !${BTN('next')}`, 3000);
  await pg.tapEl(BTN('back'));
  const back = await pg.until(`${Q} === 'Which fruit?' && ${ON(1)} && !${BTN('back')} && ${BTN('next')}?.disabled === false`, 3000);
  await pg.tapEl(OPT(0)); // apple instead
  await pg.until(`${Q} === 'Size?'`, 3000);
  await pg.tapEl(OPT(1)); // L
  const third = await pg.until(`${Q} === 'Toppings?' && ${STEPS} === '+ + >'`, 3000);
  await pg.ev(`${STEP}.focus()`);
  for (const type of ['keyDown', 'keyUp']) await pg.S('Input.dispatchKeyEvent', { type, key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  const keyed = await pg.until(`${Q} === 'Size?' && ${ON(1)} && document.activeElement === ${STEP}`, 3000);
  await pg.tapEl(BTN('next'));
  await pg.until(`${Q} === 'Toppings?'`, 3000);
  await pg.tapEl(OPT(1)); // nuts
  const unsent = !(await hlItemsSince(c, 'wc-h1', mark)).some((i: any) => i.kind === 'tool_result');
  await pg.tapEl(BTN('next')); // Send
  const want = ['"Which fruit?":"apple"', '"Size?":"L"', '"Toppings?":"nuts"'];
  const answered = await waitFn(async () => (await hlItemsSince(c, 'wc-h1', mark)).some((i: any) => i.kind === 'tool_result' && want.every((w) => i.text.includes(w))), 5000, 200);
  const gone = await pg.until(`!document.getElementById('headless-prompt')`, 3000);
  result(c, !first.timeout && !second.timeout && !back.timeout && !third.timeout && !keyed.timeout && unsent && !answered.timeout && !gone.timeout, 'H13',
    `first=${ms(first)},second=${ms(second)},back=${ms(back)},third=${ms(third)},key=${ms(keyed)},unsent=${unsent},answer=${ms(answered)},gone=${ms(gone)}`,
    "'ask 3': the first question within 5s, the later steps off, no Back or Next yet; cherry goes on to Size (step 1 answered, Back there, no Next); Back shows cherry pressed, with Next and no Back; apple, then L, reach Toppings (both steps answered); ← on the focused step shows Size with L pressed, the focus on its step; Next, nuts, and nothing is sent until Send, whose tool_result has apple, L and nuts within 5s, and the panel goes (3s each otherwise)");
  // H13.long: the most its steps get ('asklong': four questions, each header twelve full-width characters), on a PC, at
  // 390px and at 320px: every step in the row and wide enough for a finger, its header on two lines at most (then cut
  // short), the one on show in full in the line above, nothing wider than the panel. Then, at 320px, the fourth step
  // takes a tap once the three before it have their answers.
  await compose(c, 'asklong');
  const INPUTS = `[...document.querySelectorAll('#headless-prompt-steps input')]`;
  const four = await pg.until(`${INPUTS}.length === 4 && ${Q} === 'Which fruit?'`, 5000);
  // the headers as characters, not as boxes of about their width
  const drawn = await pg.ev(cjkDrawn(await pg.ev(`${INPUTS}.map((s) => s.labels[0].querySelector('[title]').title).join('')`)));
  const ROW = (min: number) => `(() => { const p = document.getElementById('headless-prompt'), head = p.querySelector('.chat-prompt-head'), bad = [];
    const row = document.getElementById('headless-prompt-steps').getBoundingClientRect();
    ${INPUTS}.forEach((s, i) => { const b = s.labels[0].getBoundingClientRect(), t = s.labels[0].querySelector('[title]');
      const lines = t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight);
      if ([...t.title].length !== 12) bad.push('header ' + (i + 1) + ' is not 12 characters');
      if (b.left < row.left - 1 || b.right > row.right + 1) bad.push('step ' + (i + 1) + ' is out of the row');
      if (b.width < 60) bad.push('step ' + (i + 1) + ' is ' + Math.round(b.width) + 'px wide');
      if (!(lines <= 2.1 && lines >= ${min})) bad.push('step ' + (i + 1) + ' has ' + lines.toFixed(1) + ' lines');
      if (s.checked && !(head.textContent.includes(t.title) && head.scrollWidth <= head.clientWidth + 1)) bad.push('the header on show is cut in the line above'); });
    if (p.scrollWidth > p.clientWidth) bad.push('the panel is ' + (p.scrollWidth - p.clientWidth) + 'px too wide');
    return bad.join('; ') || 'ok'; })()`;
  // `min`: the lines each header takes at least (at 320px two: cut after one, three or four characters of each would be left)
  const rowAt = async (min = 0): Promise<string> => ((await pg.until(`${ROW(min)} === 'ok'`, 2000)).timeout ? `not within 2s (now: ${await pg.ev(ROW(min))})` : 'ok');
  await mobile(pg, false);
  const pc = await rowAt();
  await mobile(pg, true);
  const phone = await rowAt();
  await pg.S('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 3, mobile: true });
  const narrow = await rowAt(1.5);
  const STEP4 = `${INPUTS}[3]`;
  await pg.tapEl(OPT(0)); // apple
  await pg.until(`${Q} === 'Size?'`, 3000);
  await pg.tapEl(OPT(0)); // S
  const off = await pg.until(`${Q} === 'Toppings?' && ${STEP4}.disabled`, 3000);
  await pg.tapEl(OPT(0)); // cream: the third has its answer
  await pg.until(`!${STEP4}.disabled`, 3000);
  await pg.tapEl(`${STEP4}.labels[0]`);
  const fourth = await pg.until(`${Q} === 'When?' && ${STEPS} === '+ + + >'`, 3000);
  const ticked = await rowAt(1.5); // three of them ticked now
  await pg.tapEl(OPT(0)); // now: sent
  const sent = await pg.until(`!document.getElementById('headless-prompt')`, 5000);
  await mobile(pg, true);
  result(c, !four.timeout && drawn === 'ok' && [pc, phone, narrow, ticked].every((r) => r === 'ok') && !off.timeout && !fourth.timeout && !sent.timeout, 'H13.long',
    `four=${ms(four)},glyphs=${drawn},pc=${pc},390=${phone},320=${narrow},off=${ms(off)},fourth=${ms(fourth)},ticked=${ticked},sent=${ms(sent)}`,
    "'asklong' (four questions, each header 12 full-width characters, which this Chrome draws as characters): at 1280px, 390px and 320px every step is in the row and at least 60px wide, its header on two lines at most, the one on show in full in the line above, the panel no wider than its box (2s each); at 320px each header is on two lines, and the fourth step is off until the third has its answer, then a tap on it shows the fourth question, the three before it ticked (3s), the row as required and on two lines still; its answer sends them all and the panel goes within 5s");
}

/** H12: Answer later puts its question off: its turn ends (the fake's tool_result says it is deferred), the question waits as a
 *  line above the composer, which is free again, so a message sent from it is taken. A tap on the line opens the same panel,
 *  and a tap on an option there sends the answer as a message quoting the question; then the line goes. */
async function h12(c: Ctx) {
  const { pg } = c;
  await hlUp(c, 'wc-h1');
  if ((await hlView(c, 'wc-h1'))?.headless?.deferred?.length) await api(c, 'POST', '/api/orchestrators/wc-h1/clear'); // an earlier run's: a fresh session has none
  await hlDesk(c, 'wc-h1');
  const INPUT = `document.getElementById('pane-input')`, LATER = `document.querySelector('[data-deferred]')`;
  const mark = await hlMark(c, 'wc-h1');
  // this run's words in the chat, which no earlier run's (a resumed session's) are a prefix of
  const run = crypto.randomUUID();
  const ask = `ask wc-h12-${run}`; // (the fake asks one question for any "ask …") what follows it is this turn's
  await compose(c, ask);
  const panel = await pg.until(`!!document.getElementById('headless-prompt-later') && ${INPUT}.disabled`, 5000);
  await pg.tapEl(`document.getElementById('headless-prompt-later')`);
  const line = await pg.until(`!document.getElementById('headless-prompt') && !!${LATER}?.hasAttribute('data-minimized') && ${LATER}.textContent.includes('Later: Which fruit?') && !${INPUT}.disabled`, 5000);
  const told = await waitFn(async () => (await hlItemsSince(c, 'wc-h1', mark)).some((i: any) => i.kind === 'tool_result' && i.isError && i.text.startsWith('This question is deferred: ')), 5000, 200);
  // after this turn's message and question (a resumed session's chat may hold an earlier notice); the chat's own pace, as the echo below
  const notice = await pg.until(`(() => { const t = ${CHAT}, a = t.indexOf(${js(ask)}), q = a < 0 ? -1 : t.indexOf('Which fruit?', a); return q > 0 && t.indexOf('[yoicks] Answer later', q) > q; })()`, 8000);
  const word = `meanwhile ${run}`;
  await compose(c, word);
  const went = await pg.until(`${CHAT}.includes(${js(`echo: ${word}`)})`, 8000);
  await pg.tapEl(`${LATER}.querySelector('[data-action=question-expand]')`);
  const open = await pg.until(`[...(${LATER}?.querySelectorAll('.ask-opt') ?? [])].map((b) => b.textContent).join('|').startsWith('1applered|2cherry|')`, 3000);
  await pg.tapEl(`${LATER}.querySelectorAll('.ask-opt')[1]`);
  const answered = await waitFn(async () => (await hlItemsSince(c, 'wc-h1', mark)).some((i: any) => i.kind === 'user' && i.text === '> Question: Which fruit?\n\ncherry'), 5000, 200);
  const gone = await pg.until(`!${LATER}`, 3000);
  const left = (await hlView(c, 'wc-h1'))?.headless?.deferred?.length;
  result(c, !panel.timeout && !line.timeout && !told.timeout && !notice.timeout && !went.timeout && !open.timeout && !answered.timeout && !gone.timeout && left === 0, 'H12',
    `panel=${ms(panel)},line=${ms(line)},told=${ms(told)},notice=${ms(notice)},message=${ms(went)},open=${ms(open)},answer=${ms(answered)},gone=${ms(gone)},deferred=${left}`,
    "'ask …', then Answer later: within 5s the panel is a 'Later: Which fruit?' line, the composer unlocked and the fake's tool_result says deferred; the chat says '[yoicks] Answer later' after the question within 8s; a message from the composer is echoed within 8s; the line's tap opens apple/cherry within 3s, and cherry reaches the transcript as '> Question: Which fruit?' with cherry under it within 5s; the line goes");
}

/** H4: ■ while it works ends the turn within 2s; the message that began it is back in the composer, and says interrupted after its time in the chat
 *  (what is drawn under it: its time and the mark are CSS content). */
async function h4(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const marks = `document.querySelectorAll('#chat-log .chat-user[data-cut="sent"]').length`;
  const n0 = await pg.ev(marks);
  await compose(c, 'slow 30');
  const btn = await pg.until(`!!document.getElementById('btn-desk-interrupt')`, 5000);
  const sent = await pg.until(`document.getElementById('pane-input').value === ''`, 3000); // the send answered: its field emptied
  // ■ stays where the thumb found it whatever the bubble says: its label (■'s sibling before it) set by hand to a short
  // one, a long one and back, and ■'s place measured as drawn each time
  const places: string[] = btn.timeout ? [] : await pg.ev(`(() => { const b = document.getElementById('btn-desk-interrupt'), l = b.previousElementSibling, was = l.textContent;
    const at = (t) => { l.textContent = t; const r = b.getBoundingClientRect(); return [r.left, r.top, r.width].map(Math.round).join(); };
    const p = [at('ls'), at('agent_read a label far longer than any phone has room for in one line'), at('thinking…')];
    l.textContent = was; return p; })()`);
  result(c, places.length === 3 && new Set(places).size === 1, 'H4.place', places.join('|'),
    "■'s left, top and width (px, as drawn) are the same with its typing bubble saying 'ls', a 70-character label and 'thinking…'");
  const t0 = await pg.tapEl(`document.getElementById('btn-desk-interrupt')`);
  const out = await waitFn(async () => (await hlStatus(c, 'wc-h1')) !== 'working', 2000, 50);
  const left = Date.now() - t0;
  const back = await pg.until(`document.getElementById('pane-input').value === 'slow 30'`, 2000);
  const last = `document.querySelector('#chat-log').lastElementChild`; // its bubble: the interrupt's own line isn't drawn under a message that says so
  const mark = await pg.until(`${marks} === ${n0 + 1} && ${last}.matches('.chat-user[data-cut="sent"]') && ${last}.textContent === 'slow 30' && /\\d\\d:\\d\\d\\s+· interrupted$/.test(getComputedStyle(${last}, '::after').content.replaceAll('"', ''))`, 8000, 200); // as drawn: the mark is CSS content
  await pg.ev(`(() => { const t = document.getElementById('pane-input'); t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  result(c, !btn.timeout && !sent.timeout && !out.timeout && !back.timeout && !mark.timeout, 'H4',
    `button=${ms(btn)},sent=${ms(sent)},left=${out.timeout ? 'timeout' : `${left}ms`},back=${ms(back)},mark=${ms(mark)}`,
    "'slow 30': ■ on the chat's typing bubble; its tap leaves working within 2s (/api/state); then 'slow 30' is back in the composer within 2s more, and then the chat ends with that message, its words alone, 'hh:mm · interrupted' under it, within 8s more (a fresh session's first lines wait for a transcript probe)");
}

/** H5: messages sent while it works all arrive, in order, each its own user bubble and reply. */
async function h5(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const tag = `wc-h5-${Date.now() % 100000}`;
  const mark = await hlMark(c, 'wc-h1');
  await compose(c, 'slow 2');
  if ((await waitFn(async () => (await hlStatus(c, 'wc-h1')) === 'working', 3000, 100)).timeout) throw env('wc-h1 not working');
  await compose(c, `${tag}-a`);
  await compose(c, `${tag}-b`);
  const replies = await waitFn(async () => {
    const items = await hlItemsSince(c, 'wc-h1', mark);
    const said = items.filter((i: any) => i.kind === 'user' && i.text.startsWith(tag)).map((i: any) => i.text);
    const echoed = items.filter((i: any) => i.kind === 'assistant' && i.text.startsWith(`echo: ${tag}`)).map((i: any) => i.text);
    return said.join() === `${tag}-a,${tag}-b` && echoed.join() === `echo: ${tag}-a,echo: ${tag}-b`;
  }, 10_000, 300);
  const bubbles = await pg.until(`[...document.querySelectorAll('#chat-log .chat-user')].map((e) => e.textContent.trim()).filter((t) => t.startsWith(${js(tag)})).join() === ${js(`${tag}-a,${tag}-b`)}`, 3000);
  result(c, !replies.timeout && !bubbles.timeout, 'H5', `transcript=${ms(replies)},bubbles=${ms(bubbles)}`,
    "two messages sent during 'slow 2': both user items and both replies, in order, within 10s; two user bubbles in that order on the Desk");
}

/** H8: lines it can't read: a stream_broken warning, which offers Clear (a fresh session) and nothing else. */
async function h8(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  await compose(c, 'garbage 3');
  const row = `document.querySelector('.desk-warning[data-kind="stream_broken"]')`;
  const warn = await pg.until(`!!${row}?.querySelector('[data-action="clear"]')`, 5000);
  const actions: string[] = warn.timeout ? [] : await pg.ev(`[...${row}.querySelectorAll('button')].map((b) => b.dataset.action)`);
  result(c, !warn.timeout && js(actions) === js(['clear']), 'H8', `warning=${ms(warn)},actions=${actions.join('+')}`,
    "'garbage 3': a stream_broken warning line within 5s, offering Clear alone");
}

/** H9: the to-do list, each action held on its row with Undo for 5 s (todos.ts's UNDO_WINDOW) before its request. On a PC
 *  (a mouse) an item has no ○: hovered, it shows ✓ Done and ⋯; ✓ Done there, then Undo, sends nothing. Then on a phone, in
 *  its drawer of Desks: Snooze… (its menu, its choices opening right under it) on one item and its first preset (in 1
 *  hour): a PATCH with a due an hour ahead, sent once the window is over, the item out of the Needs you count, and wc-h1
 *  not woken. A swipe left on another uncovers its actions, whose Dismiss sends DELETE ?dismiss=1; ○ on a third and a swipe
 *  right on a fourth each send a plain DELETE; each after the window, each item leaves the list, and wc-h1 is woken with a
 *  line of its own for each: dismissed (no next step) or done (H9.swipe: the swipes). On the fifth, a vertical drag is the
 *  list's scroll and does nothing to it, and a long press opens its sheet, whose first tap (Snooze…) is taken, its choices
 *  then right under it in the sheet (H9.press: the mock lost that tap). The items are written into its list while the
 *  preview is stopped: its orchestrator has no todo tool here. */
async function h9(c: Ctx) {
  const { pg } = c;
  if (!c.preview) throw env('no preview record: H9 restarts the preview to give wc-h1 five to-do items');
  const tag = `wc-h9-${Date.now() % 100000}`;
  const ids = ['e2e901', 'e2e902', 'e2e903', 'e2e904', 'e2e905'];
  const todo = (id: string, text: string) => ({ id, text: `${tag} ${text}`, agent: null, url: null, due: null, createdAt: Date.now() });
  await previewCtl(c.preview, 'stop');
  const file = path.join(deskDir(c.preview.port, 'wc-h1'), 'state', 'todos.json');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, js([todo(ids[0], 'not needed'), todo(ids[1], 'did it'), todo(ids[2], 'later'), todo(ids[3], 'swiped'), todo(ids[4], 'pressed')]), { mode: 0o600 });
  await previewCtl(c.preview, 'start');
  try {
    await hlDesk(c, 'wc-h1');
    const mark = await hlMark(c, 'wc-h1');
    const needs = `document.querySelector('#topbar [data-action="needs"]')`; // it opens the drawer of Desks, its column the list
    const count = (n: number) => `${needs}?.textContent.startsWith('Needs you · ${n}')`;
    const listed = await pg.until(`${count(5)} && document.getElementById('conn-dot').classList.contains('connected')`, 20_000, 300);
    // On a PC (a new document: a mouse, app.css's `mouse`) in its column: no ○, and the second item under the pointer shows
    // ✓ Done and ⋯; ✓ Done, then Undo (both clicked), sends nothing. Then back to the phone, the same document.
    const pc = { check: '', bare: false, hover: false, undo: false, back: false };
    const tu = Date.now();
    await mobile(pg, false);
    try {
      await loadApp(c, '#/desk/wc-h1');
      const row = `document.querySelector('#desk-panel [data-todo="${ids[1]}"]')`;
      // its buttons are an agent row's (RowIcons): hidden at rest by visibility, as W2's
      const shown = (sel: string) => `!!${row}?.querySelector('${sel}')?.checkVisibility({ visibilityProperty: true })`;
      const click = async (el: string): Promise<void> => {
        const p = await pg.at(el);
        for (const type of ['mousePressed', 'mouseReleased']) await pg.S('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
      };
      if (!(await pg.until(`!!${row}`, 5000)).timeout) {
        pc.check = await pg.ev(`getComputedStyle(${row}.querySelector('[data-action="todo-check"]')).display`);
        pc.bare = !(await pg.ev(shown('[data-action="todo-row-done"]')));
        const p = await pg.at(row);
        await pg.S('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
        pc.hover = !(await pg.until(`${shown('[data-action="todo-row-done"]')} && ${shown('[data-action="todo-more"]')}`, 2000)).timeout;
        if (pc.hover) {
          await click(`${row}.querySelector('[data-action="todo-row-done"]')`);
          const undo = `document.querySelector('#desk-panel [data-todo-undo="${ids[1]}"] [data-action="todo-undo"]')`;
          pc.undo = !(await pg.until(`!!${undo}`, 2000)).timeout;
          if (pc.undo) await click(undo);
          pc.back = !(await pg.until(`!!${row}`, 2000)).timeout;
        }
      }
    } finally {
      await mobile(pg, true);
    }
    // a tap where it lands on `el`: a menu just closed fades out over what is under it for a moment
    const tapClear = async (el: string): Promise<number> => {
      if ((await pg.until(`!!${el}`, 3000)).timeout) throw env(`not there: ${el}`);
      const p = await pg.at(el);
      if ((await pg.uncovered(el, p)).timeout) throw env(`covered: ${el}`);
      await pg.tap(p.x, p.y);
      return Date.now();
    };
    const drawer = async (): Promise<void> => { if (!(await pg.ev(`!!document.querySelector('[data-desk-drawer]')`))) await pg.tapEl(needs); };
    const item = (id: string, then = '') => `document.querySelector('[data-desk-drawer] [data-todo="${id}"]${then}')`;
    const pick = async (id: string, action: string): Promise<number> => {
      await drawer();
      await tapClear(item(id));
      return tapClear(`document.querySelector('[data-todo-menu="${id}"] [data-action="${action}"]')`);
    };
    // where a finger goes down on item `id`: its middle, nothing over it
    const on = async (id: string): Promise<{ x: number; y: number }> => {
      await drawer();
      const p = await pg.at(item(id));
      if ((await pg.uncovered(item(id), p)).timeout) throw env(`covered: ${item(id)}`);
      return p;
    };
    const reqs = (method: string, id: string, t: number) => pg.reqs.filter((q) => q.t >= t - 1000 && q.method === method && new URL(q.url).pathname.endsWith(`/todos/${id}`));
    // how long after `t` the first request of these went (none: -1)
    const after = (qs: Req[], t: number): number => (qs.length ? qs[0].t - t : -1);
    const ts = await pick(ids[2], 'todo-snooze');
    const tp = await tapClear(`document.querySelector('[data-snooze="${ids[2]}"] [data-snooze-at]')`);
    const held = await pg.until(`!!document.querySelector('[data-desk-drawer] [data-todo-undo="${ids[2]}"] [data-action="todo-undo"]')`, 2000);
    const snoozed = await waitFn(async () => {
      const due = (await hlView(c, 'wc-h1'))?.todos?.find((t: any) => t.id === ids[2])?.due ?? 0;
      return due > tp + 59 * 60_000 && due <= tp + 61 * 60_000;
    }, 9000, 100);
    const left = await pg.until(count(4), 3000);
    const patches = reqs('PATCH', ids[2], ts);
    const patch = patches.map((q) => typeof q.body?.due);
    // a swipe left on the first (140px, stamped): its actions out, Snooze, Dismiss and More, and its Dismiss tapped at once
    // (as soon as it stands still: a tap Chrome took to stop the swipe's fling, one 300ms after the lift, did nothing before the fix)
    const p0 = await on(ids[0]);
    await pg.drag(p0.x + 60, p0.y, 0, 8, 16, 0, true, -140);
    const acts = `document.querySelector('[data-desk-drawer] [data-todo-acts="${ids[0]}"]')`;
    const out = await pg.until(`${acts}?.checkVisibility() && [...${acts}.querySelectorAll('button')].map((b) => b.textContent).join() === 'Snooze,Dismiss,More'`, 2000);
    const t0 = await tapClear(`${acts}.querySelector('[data-action="swipe-dismiss"]')`);
    const gone0 = await waitFn(async () => !(await hlView(c, 'wc-h1'))?.todos?.some((t: any) => t.id === ids[0]), 9000, 100);
    // ○ on a phone: one DELETE, the one undone on the PC none; a swipe right on the fourth (160px, past 35% of its row) another
    await drawer();
    const t1 = await tapClear(item(ids[1], ' [data-action="todo-check"]'));
    const p3 = await on(ids[3]);
    const t3 = await pg.drag(p3.x - 60, p3.y, 0, 10, 16, 0, true, 160);
    const lined3 = await pg.until(`!!document.querySelector('[data-desk-drawer] [data-todo-undo="${ids[3]}"] [data-action="todo-undo"]')`, 2000);
    const gone1 = await waitFn(async () => !(await hlView(c, 'wc-h1'))?.todos?.some((t: any) => t.id === ids[1]), 9000, 100);
    const gone3 = await waitFn(async () => !(await hlView(c, 'wc-h1'))?.todos?.some((t: any) => t.id === ids[3]), 9000, 100);
    const said = (line: string) => async () => (await hlItemsSince(c, 'wc-h1', mark)).some((i: any) => i.text?.includes(line));
    const dismissed = await waitFn(said(`[yoicks] to-do dismissed by the user: ${tag} not needed`), 10_000, 300);
    const done = await waitFn(said(`[yoicks] to-do done by the user: ${tag} did it`), 10_000, 300);
    const done3 = await waitFn(said(`[yoicks] to-do done by the user: ${tag} swiped`), 10_000, 300);
    const wrong = await said(`[yoicks] to-do done by the user: ${tag} not needed`)();
    const woken = await said(`${tag} later`)(); // the done and dismissed lines are in: a wake-up for the snooze would be too
    const d0 = reqs('DELETE', ids[0], t0), d1 = reqs('DELETE', ids[1], tu), d3 = reqs('DELETE', ids[3], t3 - 2000);
    const q0 = d0.map((q) => new URL(q.url).search), q1 = d1.map((q) => new URL(q.url).search), q3 = d3.map((q) => new URL(q.url).search);
    const waited = [after(patches, tp), after(d0, t0), after(d1, t1)]; // the fourth's is H9.swipe's
    const pcOk = pc.check === 'none' && pc.bare && pc.hover && pc.undo && pc.back;
    result(c, !listed.timeout && pcOk && !held.timeout && patch.join() === 'number' && !snoozed.timeout && !left.timeout && !woken && q0.join('|') === '?dismiss=1' &&
      q1.length === 1 && q1[0] === '' && waited.every((d) => d >= 4500) && !gone0.timeout && !gone1.timeout && !dismissed.timeout && !done.timeout && !wrong, 'H9',
      `listed=${ms(listed)},pc=○:${pc.check || '?'}+bare:${pc.bare}+hover:${pc.hover}+undo:${pc.undo}+back:${pc.back},undo=${ms(held)},snooze=${patch.join() || 'none'}:${ms(snoozed)},count4=${ms(left)},snoozeWoke=${woken},dismiss=${q0.join('|') || 'none'},` +
        `done=${q1.length ? q1.map((s) => s || 'plain').join('|') : 'none'},sentAfter=${waited.join('/')}ms,gone=${ms(gone0)}/${ms(gone1)},` +
        `woken=${ms(dismissed)}/${ms(done)},doneForDismissed=${wrong}`,
      'wc-h1 with five to-do items (written while the preview was stopped): Needs you · 5 within 20s; on a PC its column draws no ○ (display: ' +
        'none) and no ✓ Done until the second item is under the pointer, then ✓ Done and ⋯ within 2s; a click on ✓ Done gives its line with Undo, a ' +
        'click on Undo the item back, within 2s each, and nothing sent; on the phone again, Snooze… on the third, In 1 hour: its ' +
        "row says so with Undo within 2s, one PATCH {due: a number}, /api/state's due an hour ahead within 9s and Needs you · 4 3s on, no " +
        'wake-up naming it; Dismiss on the first (from its swipe) sends DELETE …/todos/<it>?dismiss=1, ○ on the second one plain DELETE (none for the PC\'s undone one), ' +
        'each request ≥4.5s after its tap (the undo window), each item off /api/state within 9s; its transcript gets ' +
        '"[yoicks] to-do dismissed by the user: <first>" and "[yoicks] to-do done by the user: <second>" within 10s, and never a done line for the first');
    result(c, !out.timeout && q0.join('|') === '?dismiss=1' && !lined3.timeout && q3.join('|') === '' && after(d3, t3) >= 4500 && !gone3.timeout && !done3.timeout, 'H9.swipe',
      `left=${ms(out)}+dismiss:${q0.join('|') || 'none'},right=line:${ms(lined3)}+delete:${q3.length ? q3.map((s) => s || 'plain').join('|') : 'none'}+after:${after(d3, t3)}ms+gone:${ms(gone3)}+woken:${ms(done3)}`,
      'in the drawer, a swipe left (140px) on the first item shows its Snooze, Dismiss and More within 2s, and its Dismiss, tapped ' +
        'as soon as it stands still, is taken (DELETE ?dismiss=1, as H9 times it); a swipe right ' +
        '(160px) on the fourth gives its line with Undo within 2s, then one plain DELETE ≥4.5s after the lift, the item off /api/state within 9s ' +
        'and "[yoicks] to-do done by the user: <fourth>" in the transcript within 10s');
    // the fifth: a vertical drag on it (scrollable, as P18's: 1500px more at the column's end) scrolls the column and does
    // nothing to it; then a long press (700ms still) opens its sheet, whose first tap, Snooze…, shows its choices under it, in the sheet
    await pg.ev(`(() => { const st = document.createElement('style'); st.id = 'wc-pad';
      st.textContent = '[data-desk-drawer] #desk-panel::after { content: ""; display: block; height: 1500px; }'; document.head.append(st); })()`);
    const tf = Date.now();
    const p4 = await on(ids[4]);
    const top0 = await pg.ev(`${DRAWER_LIST}.scrollTop`);
    await pg.drag(p4.x, p4.y, -120, 10, 16, 0, true, 20);
    await sleep(500);
    const top1 = await pg.ev(`${DRAWER_LIST}.scrollTop`);
    const calm = await pg.ev(`(() => { const r = ${item(ids[4])}; return !!r && !r.style.transform && !document.querySelector('[data-todo-sheet], [data-todo-menu], [data-todo-undo="${ids[4]}"]') &&
      !document.querySelector('[data-todo-acts="${ids[4]}"]')?.checkVisibility(); })()`);
    const p5 = await on(ids[4]);
    await pg.touch('touchStart', [[p5.x, p5.y]]);
    await sleep(700);
    await pg.touch('touchEnd', []);
    const sheet = `document.querySelector('[data-todo-sheet="${ids[4]}"]')`;
    const up = await pg.until(`!!${sheet}?.querySelector('[data-action="todo-snooze"]')`, 2000);
    const noMenu = await pg.ev(`!document.querySelector('[data-todo-menu="${ids[4]}"]')`);
    let first: { ms: number; timeout: boolean } = { timeout: true, ms: 0 };
    if (!up.timeout) {
      await tapClear(`${sheet}.querySelector('[data-action="todo-snooze"]')`);
      first = await pg.until(`!!${sheet}?.querySelector('[data-snooze="${ids[4]}"] [data-snooze-at]')?.checkVisibility()`, 2000);
      if (!first.timeout) await tapClear(`${sheet}.querySelector('[data-action="sheet-cancel"]')`);
    }
    await sleep(500);
    const sent4 = [...reqs('DELETE', ids[4], tf), ...reqs('PATCH', ids[4], tf)].length;
    result(c, top1 > top0 && calm && !up.timeout && noMenu && !first.timeout && sent4 === 0, 'H9.press',
      `drag=scrollTop:${top0}->${top1}+calm:${calm},press=sheet:${ms(up)}+noMenu:${noMenu},firstTap=${ms(first)},sent=${sent4}`,
      'on the fifth item, a vertical drag (120px up, 20px across, stamped) scrolls the column and leaves the item as it was (no swipe, sheet, menu ' +
        'or line); a long press (700ms) opens its sheet within 2s and no menu; the first tap after the lift, on the sheet\'s Snooze…, shows its ' +
        'presets under it, in the sheet, within 2s (then Cancel); nothing is sent for it');
  } finally {
    await pg.ev(`document.getElementById('wc-pad')?.remove(), 1`).catch(() => {});
    for (const id of ids) await api(c, 'DELETE', `/api/orchestrators/wc-h1/todos/${id}?dismiss=1`).catch(() => {}); // the snoozed one, a failed run's leftovers
  }
}

/** H11: its Rules sheet, from its ⋮: local.md saved; a save over a change made meanwhile asks first; Reload starts it again on
 *  the same session, the Desk staying, with nothing left unread. Its local.md is put back as it was. */
async function h11(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const rules = '/api/orchestrators/wc-h1/rules';
  const local = async (): Promise<string> => (await api(c, 'GET', rules)).local;
  const first = await api(c, 'GET', rules);
  const tag = `wc-h10-${Date.now() % 100000}`;
  await compose(c, tag); // a message, so its session has a transcript to name it by
  if ((await pg.until(`${CHAT}.includes(${js(`echo: ${tag}`)})`, 5000)).timeout) throw env(`no reply to ${tag}`);
  const before = (await hlTranscript(c, 'wc-h1')).sessionId;
  const input = `document.getElementById('rules-input')`;
  const type = (text: string) => pg.ev(`(() => { const t = ${input}; t.value = ${js(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const tap = async (id: string): Promise<number> => {
    if ((await pg.until(`document.getElementById(${js(id)})?.disabled === false`, 3000)).timeout) {
      throw new Error(`no #${id} to tap; the sheet: ${await pg.ev(`document.querySelector('.rules-sheet')?.innerText.slice(0, 300) ?? '(none)'`)}`);
    }
    return pg.tapEl(`document.getElementById(${js(id)})`);
  };
  try {
    // ⚙ in its drawer of Desks (its topbar's square): Settings on the Desk on screen, then its Rules (a menu the item before
    // left open takes the first tap, to close)
    const row = `document.querySelector('#screen-settings [data-action=rules]')`;
    const gear = `document.querySelector('[data-desk-drawer] #btn-settings')`;
    for (let i = 0; i < 3; i++) {
      if (!(await pg.ev(`!!${gear}`))) {
        await pg.tapEl(DESKS_BTN);
        if ((await pg.until(`!!${gear}`, 1500)).timeout) continue; // that tap went to a menu left open
        await sleep(400); // its slide-in
      }
      await pg.tapEl(gear);
      if (!(await pg.until(`!!${row}`, 1500)).timeout) break;
    }
    await pg.tapEl(row);
    const opened = await pg.until(`${input}?.value === ${js(first.local)} && !${input}.disabled`, 3000);
    await type(`${tag} one`);
    await tap('rules-save');
    const saved = await waitFn(async () => (await local()) === `${tag} one\n`, 3000, 100);
    const unread = await pg.until(`!!document.getElementById('rules-reload')`, 3000); // the State's rulesStale
    // changed elsewhere since the sheet read it (the PC's editor, another phone)
    await api(c, 'PUT', rules, { text: `${tag} elsewhere\n`, baseRev: (await api(c, 'GET', rules)).rev });
    await type(`${tag} two`);
    await tap('rules-save');
    const asked = await pg.until(`!!document.getElementById('rules-conflict')`, 3000);
    const kept = (await local()) === `${tag} elsewhere\n`;
    await tap('rules-mine');
    const over = await waitFn(async () => (await local()) === `${tag} two\n`, 3000, 100);
    const t = Date.now(); // before the tap: its POST may be seen before the tap returns
    await tap('rules-reload');
    const closed = await pg.until(`!${input}`, 3000);
    const back = await waitFn(async () => {
      const o = await hlView(c, 'wc-h1');
      return !!o?.paneId && ['idle', 'done'].includes(o.headless.status) && o.headless.rulesStale === false && pg.posts(t, '/api/orchestrators/wc-h1/reload').length === 1;
    }, 10_000, 200);
    const after = (await hlTranscript(c, 'wc-h1')).sessionId;
    const desk = await pg.until(`!document.getElementById('screen-desk-stopped') && ${CHAT}.includes(${js(`echo: ${tag}`)})`, 3000);
    result(c, !opened.timeout && !saved.timeout && !unread.timeout && !asked.timeout && kept && !over.timeout && !closed.timeout && !back.timeout && !!before && before === after && !desk.timeout,
      'H11', `opened=${ms(opened)},saved=${ms(saved)},unread=${ms(unread)},asked=${ms(asked)},kept=${kept},over=${ms(over)},closed=${ms(closed)},back=${ms(back)},` +
        `session=${before === after ? 'same' : `${before}->${after}`},desk=${ms(desk)}`,
      "⚙ > (wc-h1) Rules: its local.md in the editor within 3s; Save writes it (GET …/rules) and offers Reload within 3s; saved over a change made elsewhere it asks first " +
        '(the file untouched), Overwrite writes it; Reload closes the sheet and one POST …/reload brings it back within 10s on the same session, rulesStale false, its Desk and chat as they were');
  } finally {
    await pg.ev(`document.getElementById('btn-rules-close')?.click()`);
    await pg.ev(`document.getElementById('btn-settings-close')?.click()`);
    const now = await api(c, 'GET', rules).catch(() => null);
    if (now && now.local !== first.local) await api(c, 'PUT', rules, { text: first.local, baseRev: now.rev }).catch(() => {});
  }
}

/** H14: the repository a message is about. The composer's picker offers wc-h1's own list (its desk.json's repos, written
 *  here by hand: the picker reads it as it opens, no restart); the one picked shows above the composer, goes with the
 *  message as its `> Repository:` line (the fake's transcript has it), shows in the chat over the words, and is gone from
 *  the composer once sent. A long path in the list fits the menu (nothing to scroll sideways), and its Edit… opens Settings
 *  on wc-h1 with its Repositories focused and in view. The file is put back. */
async function h14(c: Ctx) {
  const { pg } = c;
  if (!c.preview) throw env('no preview record: H14 writes wc-h1\'s repositories into its desk.json');
  const file = path.join(deskDir(c.preview.port, 'wc-h1'), 'desk.json');
  const before = fs.readFileSync(file, 'utf8');
  const repo = '/srv/wc-h14';
  try {
    const desk = JSON.parse(before);
    desk.repos = [repo, '/srv/wc-h14/' + 'a-directory-deep-enough/'.repeat(6) + 'a-repository-with-a-rather-long-name'];
    fs.writeFileSync(file, `${JSON.stringify(desk, null, 2)}\n`);
    await hlDesk(c, 'wc-h1');
    const mark = await hlMark(c, 'wc-h1');
    await pg.tapEl(`document.getElementById('btn-repo')`);
    const item = `document.querySelector('[data-repo-picker] [data-repo=${js(repo)}]')`;
    const listed = await pg.until(`!!${item}`, 3000);
    await pg.tapEl(item);
    const chip = await pg.until(`document.getElementById('composer-repo')?.dataset.repo === ${js(repo)}`, 3000);
    await compose(c, 'h14');
    const sent = await waitFn(async () => (await hlItemsSince(c, 'wc-h1', mark)).some((i: any) => i.kind === 'user' && i.text === `> Repository: ${repo}\n\nh14`), 5000, 200);
    const shown = await pg.until(`[...document.querySelectorAll('#chat-log .chat-repo')].some((e) => e.dataset.repo === ${js(repo)}) && !document.getElementById('composer-repo')`, 5000);
    // the long one fits the menu; Edit… lands on the Repositories field
    await pg.tapEl(`document.getElementById('btn-repo')`);
    const dd = `document.querySelector('[data-repo-picker]')`;
    const fits = await pg.until(`${dd}?.querySelectorAll('[data-path]').length === 2 && ${dd}.scrollWidth <= ${dd}.clientWidth`, 3000);
    await pg.tapEl(`${dd}.querySelector('[data-action=repos-edit]')`);
    const repos = `document.querySelector('#screen-settings [data-desk-editor="wc-h1"] [data-field=repos]')`;
    const landed = await pg.until(`!!${repos} && document.activeElement === ${repos} && (() => { const r = ${repos}.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`, 5000);
    await pg.ev(`document.getElementById('btn-settings-close')?.click()`);
    // the same on a PC (a new document: its pointer), where Settings is a dialog whose Desk pane scrolls on its own
    const click = async (el: string) => {
      const p = await pg.at(el);
      for (const type of ['mousePressed', 'mouseReleased']) await pg.S('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
    };
    let landedPc: Awaited<ReturnType<typeof pg.until>>;
    try {
      await mobile(pg, false);
      await loadApp(c, '#/desk/wc-h1');
      await pg.until(`!!document.getElementById('btn-repo')`, 5000);
      await click(`document.getElementById('btn-repo')`);
      await pg.until(`!!${dd}?.querySelector('[data-action=repos-edit]')`, 3000);
      await click(`${dd}.querySelector('[data-action=repos-edit]')`);
      landedPc = await pg.until(`!!${repos} && document.activeElement === ${repos} && (() => { const r = ${repos}.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`, 5000);
      await pg.ev(`document.getElementById('btn-settings-close')?.click()`);
    } finally {
      await mobile(pg, true);
      await loadApp(c);
    }
    result(c, !listed.timeout && !chip.timeout && !sent.timeout && !shown.timeout && !fits.timeout && !landed.timeout && !landedPc.timeout, 'H14',
      `listed=${ms(listed)},chip=${ms(chip)},sent=${sent.timeout ? 'timeout' : 'ok'},shown=${ms(shown)},fits=${ms(fits)},landed=${ms(landed)},landedPc=${ms(landedPc)}`,
      "wc-h1's repos in its desk.json: the composer's picker lists it within 3s, a tap shows it above the composer within 3s; 'h14' sent reaches the transcript as " +
        "'> Repository: <path>' then the words within 5s, and the chat shows it over them with the composer's line gone within 5s; with a long path listed too the menu " +
        "has nothing to scroll sideways within 3s, and Edit this Desk's repositories… opens Settings on wc-h1 with Repositories focused and in view within 5s, on a phone and on a PC");
  } finally {
    fs.writeFileSync(file, before);
  }
}

/** H15: what a reply suggests sending next. 'suggest' (the fake's reply ends with a hidden block of two) shows them over
 *  the composer, never the block in the chat; a pencil puts one into the composer; a tap on the other sends it as written
 *  (the transcript's user line is just it), and the row goes while the composer keeps what the pencil put there. */
async function h15(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const chips = `[...document.querySelectorAll('#composer-suggestions [data-suggestion]')].map((e) => e.dataset.suggestion).join('|')`;
  const chip = (s: string, action: string) => `document.querySelector('#composer-suggestions [data-suggestion=${js(s)}] [data-action=suggestion-${action}]')`;
  try {
    await compose(c, 'suggest');
    const shown = await pg.until(`${chips} === 'merge it|not yet' && ${CHAT}.includes('echo: suggest') && !${CHAT}.includes('<!--')`, 5000);
    await pg.tapEl(chip('not yet', 'edit'));
    const edit = await pg.until(`document.getElementById('pane-input').value === 'not yet' && ${chips} === 'merge it|not yet'`, 3000);
    const mark = await hlMark(c, 'wc-h1');
    await pg.tapEl(chip('merge it', 'send'));
    const sent = await waitFn(async () => (await hlItemsSince(c, 'wc-h1', mark)).some((i: any) => i.kind === 'user' && i.text === 'merge it'), 5000, 200);
    const gone = await pg.until(`!document.getElementById('composer-suggestions') && document.getElementById('pane-input').value === 'not yet'`, 3000);
    result(c, !shown.timeout && !edit.timeout && !sent.timeout && !gone.timeout, 'H15', `shown=${ms(shown)},edit=${ms(edit)},sent=${sent.timeout ? 'timeout' : 'ok'},gone=${ms(gone)}`,
      "'suggest' on wc-h1: 'merge it' and 'not yet' over the composer within 5s, the reply in the chat without its block; not yet's pencil puts it into the composer " +
        "within 3s; a tap on merge it sends just that (the transcript) within 5s, and the row goes within 3s with the composer's text kept");
  } finally { // no draft left for the next check
    await pg.ev(`(() => { const t = document.getElementById('pane-input'); if (t) { t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
  }
}

/** H16: a worker's thread beside the Desk's chat, on a PC. 'thread <name>' (the fake: <name> started, then two posts tagged
 *  for it, one with a summary) shows the summary on top of its post, no tag; Collapse threads keeps a line of its start and
 *  one of that post, with "1 reply", and hides both posts' words; "1 reply" opens the thread in a column at the window's
 *  right, beside the chat, that post outlined and the reply under it; Escape closes it; Show all shows everything again.
 *  It starts from Show all and leaves this device's choice as it found it (a reused profile may have it collapsed). */
async function h16(c: Ctx) {
  const { pg } = c;
  const name = `wc-t${Date.now().toString(36)}`; // its own thread, whatever this session had before
  const first = `PR #1 by ${name} waits for the event now.`, second = `CI is running for ${name}.`;
  const toggle = `document.querySelector('#topbar [data-action="threads-toggle"]')`;
  const collapsed = `(${toggle}?.getAttribute('aria-pressed') === 'true')`;
  // this run's two posts as the chat shows them in full, by their words
  const post = (words: string) => `[...document.querySelectorAll('#chat-log .chat-assistant')].find((e) => e.textContent.includes(${js(words)}))`;
  const ev = `[...document.querySelectorAll('#chat-log .chat-event')].filter((e) => e.querySelector('[data-agent=${js(name)}]'))`;
  let was: boolean | null = null;
  await mobile(pg, false);
  try {
    await hlDesk(c, 'wc-h1');
    if ((await pg.until(`!!${toggle}`, 3000)).timeout) throw env("no Collapse threads in wc-h1's topbar");
    was = await pg.ev(collapsed);
    if (was) {
      await pg.tapEl(toggle);
      if ((await pg.until(`!${collapsed}`, 2000)).timeout) throw env('Show all not taken');
    }
    await compose(c, `thread ${name}`);
    const head = await pg.until(`!!${post(first)}?.querySelector('.chat-thread')?.textContent.includes('opened PR #1, CI green')
      && !!${post(first)}.querySelector('.chat-thread [data-agent=${js(name)}]') && !!${post(second)} && ![${post(first)}, ${post(second)}].some((e) => e.textContent.includes('<!--'))`, 5000);
    await pg.tapEl(toggle);
    const lines = await pg.until(`${ev}.length === 2 && ${ev}[1].textContent.includes('opened PR #1, CI green')
      && ${ev}[1].querySelector('[data-action="thread-replies"]').textContent === '1 reply' && !${post(first)} && !${post(second)}`, 3000);
    if (!lines.timeout) await pg.tapEl(`${ev}[1].querySelector('[data-action="thread-replies"]')`);
    const open = await pg.until(`document.getElementById('thread-name')?.textContent === ${js(name)} && !!document.querySelector('#thread-log [data-at]')?.textContent.includes(${js(first)})
      && document.getElementById('thread-log').textContent.includes(${js(second)})`, 3000);
    // a column of its own at the window's right, the chat's beside it
    const placed = open.timeout ? 'not open' : await pg.ev(`(() => { const t = document.getElementById('thread-pane').getBoundingClientRect(), s = document.getElementById('screen').getBoundingClientRect();
      return Math.abs(t.right - innerWidth) < 1 && t.left >= s.right - 1 && t.width >= 320 && t.width <= 440 && t.top === 0 && s.width >= 320 ? 'ok' : JSON.stringify([t.left, t.right, t.width, t.top, s.right, s.width]); })()`);
    for (const type of ['keyDown', 'keyUp']) await pg.S('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    const closed = await pg.until(`!document.getElementById('thread-pane')`, 2000);
    await pg.tapEl(toggle);
    const all = await pg.until(`!${collapsed} && !document.querySelector('#chat-log .chat-event') && !!${post(first)} && !!${post(second)}`, 3000);
    result(c, !head.timeout && !lines.timeout && !open.timeout && placed === 'ok' && !closed.timeout && !all.timeout, 'H16',
      `head=${ms(head)},lines=${ms(lines)},open=${ms(open)},placed=${placed},closed=${ms(closed)},all=${ms(all)}`,
      `1280px, from Show all, 'thread <name>' on wc-h1: its summary on top of its post within 5s, neither post showing its tag; Collapse threads: two lines of it (its start, ` +
        'the post\'s summary with "1 reply"), both posts\' words hidden within 3s; "1 reply" opens its thread within 3s, the post outlined and the reply in it, a column at the ' +
        'window\'s right (320-440px, from the top) beside the chat; Escape closes it within 2s; Show all shows both posts again within 3s');
  } finally {
    // this device's choice as it was
    if (was !== null && await pg.ev(`!!${toggle} && ${collapsed} !== ${was}`)) await pg.tapEl(toggle);
    await mobile(pg, true);
  }
}

/** H17: a worker's thread on a phone: a sheet over the Desk's chat, the whole screen, on a history entry of its own.
 *  'thread <name>' (H16's fake); a tap on its name on top of its post opens the sheet with both posts; Back closes it onto
 *  the chat as it was scrolled, the Desk's route unchanged; Forward shows it again, and its ← closes it, the chat still there. */
async function h17(c: Ctx) {
  const { pg } = c;
  const name = `wc-p${Date.now().toString(36)}`; // its own thread, whatever this session had before
  const first = `PR #1 by ${name} waits for the event now.`, second = `CI is running for ${name}.`;
  await hlDesk(c, 'wc-h1');
  await compose(c, `thread ${name}`);
  const named = `[...document.querySelectorAll('#chat-log .chat-thread [data-agent=${js(name)}]')].at(-1)`;
  // both posts in, its turn over (no typing bubble to go and move the chat after the look)
  const head = await pg.until(`!!${named} && ${CHAT}.includes(${js(second)}) && !document.getElementById('btn-desk-interrupt')`, 5000);
  if (head.timeout) return result(c, false, 'H17', 'head=timeout', `'thread ${name}' on wc-h1: its post's heading within 5s`);
  const p = await pg.at(named);
  const scrolled = `document.getElementById('chat-log').scrollTop`;
  const top = await pg.ev(scrolled);
  const kept = `Math.abs(${scrolled} - ${top}) <= 1`;
  await pg.tap(p.x, p.y);
  const log = `(document.getElementById('thread-log')?.textContent ?? '')`;
  const open = await pg.until(`document.getElementById('thread-name')?.textContent === ${js(name)} && typeof history.state?.thread === 'number'
    && ${log}.includes(${js(first)}) && ${log}.includes(${js(second)}) && (() => { const r = document.querySelector('.thread-sheet #thread-pane').getBoundingClientRect();
      return Math.abs(r.left) < 1 && Math.abs(r.top) < 1 && Math.abs(r.right - innerWidth) < 1 && Math.abs(r.bottom - innerHeight) < 1; })()`, 3000);
  await pg.ev('history.back()');
  const back = await pg.until(`!document.querySelector('.thread-sheet') && location.hash === '#/desk/wc-h1' && ${kept}`, 3000);
  // Forward: the thread drawn once and kept (a sheet shown again once flashed its content, took it away a frame, then slid
  // it in: a tap could fall in that gap), the times its name is added to and taken from the page counted for 800ms
  const drawn = await pg.ev(`new Promise((done) => {
    let added = 0, removed = 0;
    const has = (nodes) => [...nodes].some((n) => n.nodeType === 1 && (n.id === 'thread-name' || !!n.querySelector('#thread-name')));
    const mo = new MutationObserver((ms) => { for (const m of ms) { if (has(m.addedNodes)) added++; if (has(m.removedNodes)) removed++; } });
    mo.observe(document.body, { childList: true, subtree: true });
    history.forward();
    setTimeout(() => { mo.disconnect(); done(added + '/' + removed); }, 800);
  })`);
  const again = await pg.until(`document.getElementById('thread-name')?.textContent === ${js(name)}`, 3000);
  if (!again.timeout) await pg.tapEl(`document.getElementById('btn-thread-close')`);
  const closed = await pg.until(`!document.querySelector('.thread-sheet') && history.state?.thread === undefined && location.hash === '#/desk/wc-h1' && ${kept}`, 3000);
  result(c, !open.timeout && !back.timeout && drawn === '1/0' && !again.timeout && !closed.timeout, 'H17',
    `head=${ms(head)},top=${top},open=${ms(open)},back=${ms(back)},drawn=${drawn},again=${ms(again)},closed=${ms(closed)}`,
    `390px, 'thread <name>' on wc-h1: a tap on its name over its post opens its thread within 3s, both posts in it, a sheet over the whole screen on a ` +
      "history entry of its own; Back closes it within 3s onto #/desk/wc-h1, the chat's scrollTop as before (±1px); Forward shows it again within 3s, " +
      "drawn once and kept (drawn=1/0: its name added once, never taken away, in 800ms), and ← " +
      'closes it within 3s, its entry gone, the chat still where it was');
}

/** H7: the preview restarts: wc-h1 comes back on the same session, its chat still there. */
async function h7(c: Ctx) {
  const { pg } = c;
  if (!c.preview) throw env('no preview record: H7 restarts the preview');
  await hlDesk(c, 'wc-h1');
  const tag = `wc-h7-${Date.now() % 100000}`;
  await compose(c, tag);
  if ((await pg.until(`${CHAT}.includes(${js(`echo: ${tag}`)})`, 5000)).timeout) throw env(`no reply to ${tag}`);
  const before = (await hlTranscript(c, 'wc-h1')).sessionId;
  await previewCtl(c.preview, 'stop');
  await previewCtl(c.preview, 'start');
  const back = await waitFn(async () => ['idle', 'done'].includes((await hlStatus(c, 'wc-h1')) ?? ''), 10_000, 300);
  const after = (await hlTranscript(c, 'wc-h1')).sessionId;
  const chat = await pg.until(`${CHAT}.includes(${js(`echo: ${tag}`)}) && document.getElementById('conn-dot').classList.contains('connected')`, 20_000, 300);
  result(c, !back.timeout && !!before && before === after && !chat.timeout, 'H7', `back=${ms(back)},session=${before === after ? 'same' : `${before}->${after}`},chat=${ms(chat)}`,
    'preview stop + start: wc-h1 running again within 10s on the same session id; the page reconnects and its chat still has the earlier reply within 20s');
}

/** S2: a Desk's desk.json edited at the PC (wc-o2's label): Settings names what the bridge hasn't taken up and restarts
 *  it; the bridge comes back as the same process on the new config, and the page reconnects. The file is put back, with
 *  one more restart. */
async function s2(c: Ctx) {
  const { pg } = c;
  if (!c.preview) throw env('no preview record: S2 edits wc-o2\'s desk.json and restarts the preview');
  const dir = previewDir(c.preview.port);
  const file = path.join(deskDir(c.preview.port, 'wc-o2'), 'desk.json');
  const before = fs.readFileSync(file, 'utf8');
  const pid = (): string => fs.readFileSync(path.join(dir, 'state', 'bridge.pid'), 'utf8').trim();
  const labelOf = async (): Promise<string | undefined> => (await hlView(c, 'wc-o2'))?.label;
  /** the bridge back, with `label` on wc-o2 and nothing left to take up */
  const applied = (label: string, wait: number) => waitFn(async () => {
    try {
      const st = await api(c, 'GET', '/api/state');
      return st.orchestrators.find((o: any) => o.name === 'wc-o2')?.label === label && st.configStale.length === 0;
    } catch { return false; } // down for a moment
  }, wait, 200);
  const was = await labelOf();
  const label = `wc-s2-${Date.now() % 100000}`;
  const pid0 = pid();
  try {
    fs.writeFileSync(file, js({ ...JSON.parse(before), label }, null, 1));
    await pg.goto(BASE);
    await pg.goto('#/settings');
    const told = await pg.until(`document.getElementById('config-stale')?.textContent.includes('the Desks') && !!document.getElementById('btn-restart-bridge')`, 5000);
    const untouched = (await labelOf()) === was; // not before the restart
    // scrolled to the sheet's end and then back into view, the banner is clear of the sheet's header (the header
    // stands outside what scrolls: under a sticky one, what is scrolled into view lands beneath it)
    const clear = await pg.ev(`(async () => { const b = document.getElementById('config-stale'), body = b.closest('.settings-sheet-body');
      const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (!body) return false;
      body.scrollTop = body.scrollHeight; await frames();
      const down = body.scrollTop > 0;
      b.scrollIntoView({ block: 'nearest' }); await frames();
      // by its place, and by what is drawn at its top not being the header (a toast of an item before may lie over
      // it for a moment: that isn't this check's)
      const header = document.querySelector('.settings-sheet-head'), r = b.getBoundingClientRect(), head = header.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 6);
      return down && r.top >= head.bottom - 1 && !header.contains(hit) ? true
        : 'down=' + down + ',top=' + r.top + ',head=' + head.bottom + ',hit=' + (hit?.id || hit?.className) + ',scroll=' + body.scrollHeight + '/' + body.clientHeight; })()`);
    await pg.tapEl(`document.getElementById('btn-restart-bridge')`);
    await pg.until(`!!document.getElementById('cf-ok')`, 3000);
    const t = Date.now();
    await pg.tapEl(`document.getElementById('cf-ok')`);
    const back = await applied(label, 15_000);
    const same = pid() === pid0;
    const page = await pg.until(`!document.getElementById('config-stale') && document.getElementById('conn-dot').classList.contains('connected')`, 20_000, 300);
    const once = pg.posts(t - 1000, '/api/bridge/restart').length === 1;
    result(c, !told.timeout && untouched && clear === true && !back.timeout && same && !page.timeout && once, 'S2',
      `told=${ms(told)},untouched=${untouched},clear=${clear},back=${ms(back)},pid=${same ? 'same' : 'changed'},page=${ms(page)},posts=${pg.posts(t - 1000, '/api/bridge/restart').length}`,
      "wc-o2's desk.json label changed on disk: Settings names the Desks as not taken up within 5s (the State's label as it was), its banner clear of the sheet's header when scrolled back into view; Restart the bridge… > Restart sends one " +
        'POST /api/bridge/restart, the bridge is back within 15s under the same pid with the new label and nothing left to take up, and the page reconnects with the banner gone within 20s');
  } finally {
    fs.writeFileSync(file, before);
    await api(c, 'POST', '/api/bridge/restart').catch(() => {});
    if ((await applied(was ?? '', 20_000)).timeout) throw env('the preview did not come back on its own files after S2');
    await pg.until(`document.getElementById('conn-dot').classList.contains('connected')`, 20_000, 300);
  }
}

/** S3: the app saves into the preview's config.json and a Desk's own files. Settings' switch for the periodic check writes
 *  `"canary": false` into config.json and takes it out again, and its Public URL field writes `public_url`, with no
 *  restart asked for; one more launch profile added there writes its argv, and the banner names the launch profiles (all
 *  three in its General); a Desk's label saved from Settings' Desks (on the Desk on screen, wc-o2) is in its desk.json and
 *  the banner names the Desks, no Desk in config.json and no env in its desk.json; one more env variable added there is in
 *  its env.json (0600) and named in the sheet, its value nowhere on the page. Every other key is as it was. The files are
 *  put back as they were (the bridge never took the label up). */
async function s3(c: Ctx) {
  const { pg } = c;
  if (!c.preview) throw env('no preview record: S3 saves into the preview\'s config.json');
  const file = path.join(previewDir(c.preview.port), 'config', 'config.json');
  const before = fs.readFileSync(file, 'utf8');
  const cfg = (): any => JSON.parse(fs.readFileSync(file, 'utf8'));
  const deskFile = path.join(deskDir(c.preview.port, 'wc-o2'), 'desk.json');
  const deskBefore = fs.readFileSync(deskFile, 'utf8');
  const desk = (): any => JSON.parse(fs.readFileSync(deskFile, 'utf8'));
  const envFile = path.join(deskDir(c.preview.port, 'wc-o2'), 'env.json');
  const envBefore = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : null;
  const envs = (): any => { try { return JSON.parse(fs.readFileSync(envFile, 'utf8')); } catch { return {}; } };
  const label = `wc-s3-${Date.now() % 100000}`;
  const sw = `document.getElementById('config-canary')`;
  try {
    await pg.goto(BASE);
    await pg.goto('#/settings');
    await settingsGeneral(pg);
    const shown = await pg.until(`${sw}?.checked === true && !${sw}.disabled && !document.getElementById('config-stale')`, 5000);
    const t = Date.now();
    await pg.tapEl(sw);
    const off = await waitFn(() => cfg().canary === false, 3000, 100);
    const grep = /"canary"\s*:\s*false/.test(fs.readFileSync(file, 'utf8')); // as scripts/claude-canary.sh looks for it
    const quiet = await pg.until(`${sw}?.checked === false && !${sw}.disabled && !document.getElementById('config-stale')`, 3000); // read by the script, not the bridge
    await pg.tapEl(sw);
    const on = await waitFn(() => !('canary' in cfg()), 3000, 100);
    await pg.until(`${sw}?.checked === true && !${sw}.disabled`, 3000);
    // the public URL, from the field under its row: in the file as typed, and nothing to restart for
    const typeInto = (el: string, text: string) => pg.ev(`(() => { const i = ${el};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${js(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const url = `https://${label}.example.ts.net`;
    await pg.tapEl(`document.getElementById('btn-public-url')`);
    await pg.until(`!!document.querySelector('#public-url-editor [data-field=public-url]')`, 3000);
    await typeInto(`document.querySelector('#public-url-editor [data-field=public-url]')`, url);
    await pg.tapEl(`document.querySelector('#public-url-editor [data-action=public-url-save]')`);
    const pub = await waitFn(() => cfg().public_url === url, 3000, 100);
    const pubShown = await pg.until(`document.getElementById('config-public-url')?.textContent === ${js(url)} && !document.getElementById('public-url-editor')
      && !document.getElementById('config-stale')`, 3000);
    // one more launch profile, one argument per line: in the file as typed, and its banner names what waits for a restart
    const profile = `document.querySelector('[data-profile-new]')`;
    await pg.tapEl(`document.querySelector('[data-action=profile-add]')`);
    await pg.until(`!!${profile}?.querySelector('[data-field=profile-argv]')`, 3000);
    await typeInto(`${profile}.querySelector('[data-field=profile-name]')`, label);
    await pg.ev(`(() => { const i = ${profile}.querySelector('[data-field=profile-argv]');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(i, 'claude\\n--model\\nhaiku'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await pg.tapEl(`${profile}.querySelector('[data-action=profile-save]')`);
    const prof = await waitFn(() => js(cfg().launch_profiles?.[label]?.argv) === js(['claude', '--model', 'haiku']), 3000, 100);
    const profShown = await pg.until(`document.querySelector('[data-profile=${js(label)}] .settings-row-value')?.textContent === 'claude --model haiku' && !${profile}
      && document.getElementById('config-stale')?.textContent.includes('the launch profiles')`, 5000);
    // wc-o2's label, from Settings' Desks: on the Desk on screen (BASE's)
    await pg.tapEl(`document.querySelector('#screen-settings [data-part=desks]')`);
    const ed = `document.querySelector('#screen-settings [data-desk-editor="wc-o2"]')`;
    const editor = await pg.until(`!!${ed}?.querySelector('[data-field=label]') && ${ed}.querySelector('[data-action=desk-save]').disabled === false`, 3000);
    await typeInto(`${ed}.querySelector('[data-field=label]')`, label);
    // and its repositories, one per line, saved with it (the picker reads them as they are: no restart for them)
    await pg.ev(`(() => { const i = ${ed}.querySelector('[data-field=repos]');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(i, '/srv/${label}\\n~/src/${label}'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await pg.ev(`${ed}.querySelector('[data-action=desk-save]').scrollIntoView({ block: 'center' })`);
    await pg.tapEl(`${ed}.querySelector('[data-action=desk-save]')`);
    const saved = await waitFn(() => { const o = desk(); return o.label === label && js(o.repos) === js([`/srv/${label}`, `~/src/${label}`]); }, 3000, 100);
    // read again: its fields are the file's, it says so, and its banner (Settings' own) names what waits for a restart
    const told = await pg.until(`${ed}?.querySelector('[data-field=label]').value === ${js(label)} && !!${ed}.querySelector('[data-field=saved]')
      && document.querySelector('#screen-settings #config-stale')?.textContent.includes('the Desks')`, 5000);
    // one more env variable for it: in the file, named in the sheet with its value hidden, and that value nowhere on the page
    const secret = `${label}-value`;
    await pg.tapEl(`${ed}.querySelector('[data-action=env-add]')`);
    await pg.until(`!!${ed}?.querySelector('[data-field=env-name]')`, 3000);
    await typeInto(`${ed}.querySelector('[data-field=env-name]')`, 'WC_S3');
    await typeInto(`${ed}.querySelector('[data-field=env-value]')`, secret);
    await pg.tapEl(`${ed}.querySelector('[data-action=env-set]')`);
    const env = await waitFn(() => envs().WC_S3 === secret, 3000, 100);
    const masked = await pg.until(`!!${ed}?.querySelector('[data-env-var="WC_S3"]') && !${ed}.querySelector('[data-env-editor]')
      && !document.documentElement.innerHTML.includes(${js(secret)})`, 5000);
    // no Desk in config.json, no env in its desk.json, its env.json 0600; nothing else of the files moved: with what was
    // set taken back out, each parses to what it was
    const now = cfg(), was = JSON.parse(before), d = desk(), dWas = JSON.parse(deskBefore), e = envs();
    const moved = !('orchestrators' in now) && !('env' in d);
    const envMode = (fs.statSync(envFile).mode & 0o777).toString(8);
    if ('public_url' in was) now.public_url = was.public_url; else delete now.public_url;
    if (now.launch_profiles) delete now.launch_profiles[label];
    if (now.launch_profiles && !Object.keys(now.launch_profiles).length && !was.launch_profiles) delete now.launch_profiles;
    d.label = dWas.label;
    delete d.repos;
    delete e.WC_S3;
    const rest = js(now) === js(was) && js(Object.keys(now)) === js(Object.keys(was)) && js(d) === js(dWas) && js(e) === js(envBefore === null ? {} : JSON.parse(envBefore));
    const patches = pg.reqs.filter((q) => q.t >= t - 1000 && q.method === 'PATCH' && new URL(q.url).pathname === '/api/config').length;
    result(c, !shown.timeout && !off.timeout && grep && !quiet.timeout && !on.timeout && !pub.timeout && !pubShown.timeout && !prof.timeout && !profShown.timeout && !editor.timeout
      && !saved.timeout && !told.timeout && !env.timeout && !masked.timeout && moved && envMode === '600' && rest && patches === 6, 'S3',
      `shown=${ms(shown)},off=${ms(off)},grep=${grep},quiet=${ms(quiet)},on=${ms(on)},pub=${ms(pub)},pubShown=${ms(pubShown)},prof=${ms(prof)},profShown=${ms(profShown)},` +
        `editor=${ms(editor)},saved=${ms(saved)},told=${ms(told)},env=${ms(env)},masked=${ms(masked)},moved=${moved},envMode=${envMode},rest=${rest},patches=${patches}`,
      "Settings' periodic-check switch writes \"canary\": false into config.json within 3s (as the script greps it) with no restart asked, and takes the key out again; its Public URL > Edit > " +
        "an address > Save writes public_url within 3s and shows it, no restart asked (all three in its General); Launch profiles > Add a profile > a name and a command a line per argument > Add writes its argv " +
        "within 3s, shows it and the banner names the launch profiles within 5s; Desks (on wc-o2, the Desk on screen) > a label and two repositories > Save writes them within 3s, it shows as saved and " +
        "the banner names the Desks within 5s, no Desk in config.json and no env in its desk.json; Add a variable > a name and a value > Add writes it into its env.json (0600) within 3s, " +
        "the sheet names it and the value is nowhere on the page within 5s; the files' other keys and their order as they were; 6 PATCH /api/config");
  } finally {
    await pg.ev(`document.getElementById('btn-settings-close')?.click()`);
    fs.writeFileSync(file, before);
    fs.writeFileSync(deskFile, deskBefore);
    if (envBefore === null) fs.rmSync(envFile, { force: true }); else fs.writeFileSync(envFile, envBefore);
  }
}

/** S4: one more Desk, from a phone: "+" stands after the Desks on the rail of its drawer of Desks (its topbar's square) and
 *  opens Settings on the form for it (a name to give; nothing is saved here), and a Desk that has never run says what a
 *  Desk is over its Start. */
async function s4(c: Ctx) {
  const { pg } = c;
  await pg.goto(BASE);
  const what = await pg.until(`document.querySelector('#screen-desk-stopped #desk-what')?.textContent.startsWith('A Desk is an orchestrator')
    && !!document.getElementById('btn-desk-start')`, 3000);
  const plus = `document.querySelector('[data-desk-drawer] #btn-desk-add')`;
  const t = Date.now();
  try {
    await pg.tapEl(DESKS_BTN);
    await pg.until(`!!${plus}`, 3000);
    await sleep(400); // its slide-in
    const last = await pg.ev(`${plus}?.previousElementSibling === [...document.querySelectorAll('[data-desk-drawer] #desk-rail a.sidebar-desk')].at(-1)
      && ${plus}.getAttribute('aria-label') === 'Add a Desk'`);
    await pg.tapEl(plus);
    const sheet = await pg.until(`location.hash === '#/settings' && !!document.querySelector('#screen-settings [data-settings-desk="+"][aria-current]')
      && !!document.querySelector('#screen-settings [data-desk-editor=""] [data-field=name]')`, 3000);
    await pg.tapEl(`document.getElementById('btn-settings-close')`);
    const closed = await pg.until(`!document.getElementById('screen-settings') && !!document.getElementById('screen-desk-stopped')`, 3000);
    const patches = pg.reqs.filter((q) => q.t >= t && q.method === 'PATCH').length; // from the tap on (S3's saves end right before)
    result(c, !what.timeout && last === true && !sheet.timeout && !closed.timeout && patches === 0, 'S4',
      `what=${ms(what)},last=${last},sheet=${ms(sheet)},closed=${ms(closed)},patches=${patches}`,
      "wc-o2's Desk, never run, says what a Desk is over its Start within 3s; on the rail of its drawer of Desks, + (Add a Desk) comes after the last Desk; a tap opens Settings on the form for one more, its name field, within 3s, " +
        '✕ closes it back to the Desk within 3s; nothing is saved');
  } finally {
    await pg.ev(`document.getElementById('btn-settings-close')?.click()`);
    await pg.goto(BASE);
  }
}

/** S5: a Desk's schedules, from Settings' Desks (wc-o2's, the Desk on screen, which never runs): + Add a schedule, a time and an
 *  instruction, Add writes it into its desk.json's `schedules`; Run now is off (its Desk isn't running); the list's switch
 *  turns it off in the file; Delete… takes it out. The file is put back as it was. */
async function s5(c: Ctx) {
  const { pg } = c;
  if (!c.preview) throw env('no preview record: S5 saves into wc-o2\'s desk.json');
  const file = path.join(deskDir(c.preview.port, 'wc-o2'), 'desk.json');
  const before = fs.readFileSync(file, 'utf8');
  const mine = (): any[] | undefined => JSON.parse(fs.readFileSync(file, 'utf8')).schedules;
  const prompt = `wc-s5 ${Date.now() % 100000}: say hello`;
  const sheet = `document.querySelector('.schedules-sheet')`;
  const ed = `${sheet}?.querySelector('[data-schedule-editor]')`;
  const set = (el: string, text: string, proto = 'HTMLInputElement') => pg.ev(`(() => { const i = ${el};
    Object.getOwnPropertyDescriptor(${proto}.prototype, 'value').set.call(i, ${js(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const t = Date.now();
  try {
    await pg.goto(BASE);
    await pg.goto('#/settings'); // on the Desk on screen
    const open = `document.querySelector('#screen-settings [data-action=schedules]')`;
    await pg.until(`!!${open}`, 5000);
    await pg.tapEl(open);
    const listed = await pg.until(`!!${sheet}?.querySelector('[data-action=schedule-add]') && !${sheet}.querySelector('[data-action=schedule-add]').disabled`, 3000);
    await pg.tapEl(`${sheet}.querySelector('[data-action=schedule-add]')`);
    await pg.until(`!!${ed}?.querySelector('[data-field=at]')`, 3000);
    await set(`${ed}.querySelector('[data-field=at]')`, '07:30');
    await set(`${ed}.querySelector('[data-field=prompt]')`, prompt, 'HTMLTextAreaElement');
    // Wake the Desk: only when a check finds something new (its command, a new line by default), and the example says so
    await pg.ev(`${ed}.querySelector('[data-field=trigger] input[value=check]').scrollIntoView({ block: 'center' })`);
    await pg.tapEl(`${ed}.querySelector('[data-field=trigger] input[value=check]')`);
    await pg.until(`!${ed}?.querySelector('[data-field=check]')?.classList.contains('hidden')`, 3000);
    await set(`${ed}.querySelector('[data-field=command]')`, 'true', 'HTMLTextAreaElement');
    const example = await pg.until(`/at 07:30: its check found 2 new lines\\n[^]*'s instruction for it: wc-s5 /.test(${ed}?.querySelector('[data-field=example]')?.textContent ?? '')`, 3000);
    await pg.ev(`${ed}.querySelector('[data-action=schedule-save]').scrollIntoView({ block: 'center' })`);
    await pg.tapEl(`${ed}.querySelector('[data-action=schedule-save]')`);
    const added = await waitFn(() => { const s = mine()?.[0]; return s?.at === '07:30' && s.prompt === prompt && s.command === 'true' && s.wake_on === 'new_lines' && !('enabled' in s); }, 3000, 100);
    const id = mine()?.[0]?.id ?? '';
    // read again: an existing one now, saved; Run now off while its Desk doesn't run
    const told = await pg.until(`!!${ed}?.querySelector('[data-field=saved]') && ${ed}.querySelector('[data-action=schedule-run]')?.disabled === true
      && ${ed}.querySelector('[data-field=run-why]')?.textContent === 'Its Desk isn’t running'`, 5000);
    await pg.tapEl(`${ed}.querySelector('[data-action=schedule-back]')`);
    const row = `${sheet}?.querySelector('[data-schedule="${id}"]')`;
    const shown = await pg.until(`${row}?.querySelector('[data-field=when]')?.textContent === '07:30 · every day' && ${row}.querySelector('input[type=checkbox]').checked`, 3000);
    await pg.tapEl(`${row}.querySelector('input[type=checkbox]')`);
    const off = await waitFn(() => mine()?.[0]?.enabled === false, 3000, 100);
    const offShown = await pg.until(`${row}?.querySelector('[data-field=status]')?.textContent === 'Off' && !${row}.querySelector('input[type=checkbox]').disabled`, 3000);
    await pg.tapEl(`${row}.querySelector('[data-action=schedule-open]')`);
    await pg.until(`!!${ed}?.querySelector('[data-action=schedule-delete]')`, 3000);
    await pg.ev(`${ed}.querySelector('[data-action=schedule-delete]').scrollIntoView({ block: 'center' })`);
    await pg.tapEl(`${ed}.querySelector('[data-action=schedule-delete]')`);
    await pg.until(`!!document.getElementById('cf-ok')`, 3000);
    await pg.tapEl(`document.getElementById('cf-ok')`);
    const gone = await waitFn(() => !mine()?.length, 3000, 100);
    const empty = await pg.until(`!!${sheet}?.querySelector('[data-field=none]')`, 3000);
    const patches = pg.reqs.filter((q) => q.t >= t && q.method === 'PATCH' && new URL(q.url).pathname === '/api/config').length;
    result(c, !listed.timeout && !example.timeout && !added.timeout && !told.timeout && !shown.timeout && !off.timeout && !offShown.timeout && !gone.timeout && !empty.timeout && patches === 3, 'S5',
      `listed=${ms(listed)},example=${ms(example)},added=${ms(added)},told=${ms(told)},shown=${ms(shown)},off=${ms(off)},offShown=${ms(offShown)},gone=${ms(gone)},empty=${ms(empty)},patches=${patches}`,
      "Settings (on wc-o2) > Schedules lists its schedules within 3s; + Add a schedule > 07:30, an instruction, Only when a check finds something new (its example: found 2 new lines, the instruction, within 3s) and a command > Add writes them (wake_on new_lines) into its desk.json within 3s, and the sheet says it was saved, " +
        "Run now off (its Desk isn't running) within 5s; the list shows it (07:30 · every day, on) within 3s; its switch writes enabled: false within 3s and the row says Off; " +
        'Delete… > Delete takes it out of the file within 3s and the list is empty; 3 PATCH /api/config');
  } finally {
    await pg.ev(`document.getElementById('cf-cancel')?.click(); document.getElementById('btn-schedules-close')?.click()`);
    await pg.ev(`document.getElementById('btn-settings-close')?.click()`);
    fs.writeFileSync(file, before);
  }
}

/** H-T2: the real wc-h2 (haiku, no yoicks tools): a reply, a question answered, ■, a message sent while it works, Clear. */
async function ht2(c: Ctx) {
  const { pg } = c;
  if (!(await hlView(c, 'wc-h2'))) throw env(`no wc-h2 on this preview: ${H_HINT}`);
  if (!c.preview) throw env('no preview record: H-T2 gives wc-h2 its model in its dir');
  // it answers on haiku: its dir's local settings (the bridge writes only settings.json there), read at its start
  const local = path.join(deskDir(c.preview.port, 'wc-h2'), 'orchestrator', '.claude', 'settings.local.json');
  let settings: Record<string, unknown> = {};
  try { settings = JSON.parse(fs.readFileSync(local, 'utf8')); } catch { /* none yet */ }
  if (settings.model !== 'haiku') {
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, js({ ...settings, model: 'haiku' }));
    if ((await hlView(c, 'wc-h2'))?.paneId) await api(c, 'POST', '/api/orchestrators/wc-h2/stop'); // started before it: again
  }
  await hlDesk(c, 'wc-h2');
  const status = (s: string[], wait: number) => waitFn(async () => s.includes((await hlStatus(c, 'wc-h2')) ?? ''), wait, 300);
  const out: string[] = [];
  let ok = true;
  const step = (name: string, pass: boolean, v: string) => { out.push(`${name}=${v}`); ok &&= pass; };

  // a resumed session may have said OK before: one more
  const oks = `[...document.querySelectorAll('#chat-log .chat-assistant')].filter((e) => e.textContent.trim() === 'OK').length`;
  const ok0 = await pg.ev(oks);
  await compose(c, OK_PROMPT);
  const okReply = await pg.until(`${oks} > ${ok0}`, 60_000, 300);
  const okDone = await status(['done', 'idle'], 30_000);
  step('ok', !okDone.timeout && !okReply.timeout, `${ms(okReply)}/${ms(okDone)}`);
  // only haiku from here on (the weekly quota): the session's file says which model answered
  const sid = (await hlTranscript(c, 'wc-h2')).sessionId;
  const root = path.join(pinnedAccount() || path.join(os.homedir(), '.claude'), 'projects');
  const file = fs.readdirSync(root).map((d) => path.join(root, d, `${sid}.jsonl`)).find((f) => fs.existsSync(f));
  // the model of its last assistant line, this OK (other lines name the account's default model too)
  const model = file && fs.readFileSync(file, 'utf8').split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((l) => l?.type === 'assistant').at(-1)?.message?.model;
  if (!model?.includes('haiku')) throw env(`wc-h2 answered on ${model ?? 'an unknown model'}, not haiku: stopped here`);

  await compose(c, ASK_PROMPT);
  const panel = await pg.until(`document.querySelectorAll('#headless-prompt .ask-opt:not(.ask-extra)').length === 3`, 60_000, 300);
  if (!panel.timeout) await pg.tapEl(`[...document.querySelectorAll('#headless-prompt .ask-opt:not(.ask-extra)')].find((b) => /cherry/.test(b.textContent))`);
  const asked = await status(['done', 'idle'], 60_000);
  step('ask', !panel.timeout && !asked.timeout && !(await hlView(c, 'wc-h2'))?.headless?.pending, `${ms(panel)}/${ms(asked)}`);

  const LONG = 'Write the numbers from 1 to 300, one per line, and nothing else.';
  const mark = await hlMark(c, 'wc-h2');
  await compose(c, LONG);
  const busy = await status(['working'], 15_000);
  // sent while it works: queued until the turn ends (no tool call to take it in at), which ■ brings
  const mid = `wc-mid-${Date.now() % 100000}: reply with exactly the word MID and nothing else.`;
  await compose(c, mid);
  await sleep(1000);
  const still = (await hlStatus(c, 'wc-h2')) === 'working';
  const t0 = await pg.tapEl(`document.getElementById('btn-desk-interrupt')`).catch(() => 0);
  const bubble = await pg.until(`[...document.querySelectorAll('#chat-log .chat-user')].some((e) => e.textContent.includes(${js(mid.slice(0, 14))}))`, 60_000, 300);
  const cut = await waitFn(async () => (await hlItemsSince(c, 'wc-h2', mark)).some((i: any) => i.kind === 'assistant' && i.text.trim() === 'MID'), 60_000, 500);
  step('midTurn', !busy.timeout && still && !!t0 && !bubble.timeout && !cut.timeout, `${ms(busy)}/working=${still}/${ms(bubble)}/${ms(cut)}`);
  await status(['done', 'idle'], 60_000);

  await pg.tapEl(`document.getElementById('btn-desk-menu')`); // its ⋮, then Clear
  await pg.until(`!!document.getElementById('hm-clear')`, 3000); // Mantine's menu opens through a transition
  await pg.tapEl(`document.getElementById('hm-clear')`);
  await pg.until(`!!document.querySelector('#modal-root #cf-ok')`, 3000); // Mantine's modal mounts through a transition
  await pg.tapEl(`document.querySelector('#modal-root #cf-ok')`);
  const cleared = await pg.until(`${CHAT} === 'No messages yet.'`, 15_000, 300);
  const fresh = (await hlTranscript(c, 'wc-h2')).sessionId;
  step('clear', !cleared.timeout && fresh !== sid, `${ms(cleared)}/${fresh === sid ? 'same-session' : 'new'}`);
  result(c, ok, 'H-T2', out.join(','),
    "wc-h2 (haiku): 'OK' answered; the question answered from the panel; a message sent while it works (still working 1s later), then ■: its user bubble and the reply MID; Clear empties the chat on a new session");
}

// ── Tier 2 items (real Claude in wc-claude, and the real headless wc-h2) ──

async function sendPrompt(c: Ctx, pane: string, text: string) {
  guard(c.rec, pane);
  await api(c, 'POST', `/api/panes/${enc(pane)}/input`, { text, enter: true, clear: true });
}
const statusFrame = (c: Ctx, pane: string, to: string, t: number, ms: number) =>
  waitFn(() => c.pg.wsRecv.some((f) => f.t >= t && f.msg.type === 'agent_status' && f.msg.paneId === pane && f.msg.to === to), ms, 200);
const ms = (r: { ms: number; timeout: boolean }) => (r.timeout ? 'timeout' : `${r.ms}ms`);

async function p4t2(c: Ctx) {
  const { pg } = c;
  const cl = c.rec.names.claude;
  await pg.ev(`localStorage.setItem('herdr_notifications', 'true')`);
  await pg.goto(BASE);
  const other = await pg.cdp.send('Target.createTarget', { url: 'about:blank' });
  await pg.cdp.send('Target.activateTarget', { targetId: other.targetId });
  try {
    const hidden = await pg.until('document.hidden', 3000);
    if (hidden.timeout) throw env('could not hide the page');
    const t0 = Date.now();
    await sendPrompt(c, cl, OK_PROMPT);
    const w = await statusFrame(c, cl, 'working', t0, 15_000);
    const d = await statusFrame(c, cl, 'done', t0, 90_000);
    const n = await pg.until(`${notifsJs}.then((t) => t.length === 1 && t[0] === ${js(cl)})`, 10_000, 200);
    await pg.cdp.send('Target.activateTarget', { targetId: pg.targetId });
    await pg.goto(`#/pane/${enc(cl)}`);
    const z = await pg.until(`${notifsJs}.then((t) => t.length === 0)`, 2000);
    result(c, !w.timeout && !d.timeout && !n.timeout && !z.timeout, 'P4-T2', `working=${ms(w)},done=${ms(d)},notif=${ms(n)},cleared=${ms(z)}`,
      'hidden page: wc-claude done -> 1 OS notification tagged with its pane id within 10s; opening the pane clears it within 2s');
  } finally {
    await pg.cdp.send('Target.activateTarget', { targetId: pg.targetId });
    await pg.cdp.send('Target.closeTarget', { targetId: other.targetId }).catch(() => {});
  }
}

async function p17t2(c: Ctx) {
  const cl = c.rec.names.claude;
  if ((await paneOf(c, cl))?.agent?.status !== 'done') {
    const t0 = Date.now();
    await sendPrompt(c, cl, OK_PROMPT);
    if ((await statusFrame(c, cl, 'done', t0, 90_000)).timeout) throw new Error('wc-claude never done');
  }
  await c.pg.goto(BASE);
  await c.pg.goto(`#/pane/${enc(cl)}`);
  const seq = (await paneOf(c, cl))?.agent?.completionSeq;
  const r = await c.pg.until(`JSON.parse(localStorage.getItem('herdr_seen_done') || '{}')[${js(cl)}] === ${js(seq)}`, 3000);
  result(c, seq != null && !r.timeout, 'P17-T2', `completionSeq=${seq},seen=${ms(r)}`, 'opening a done wc-claude records herdr_seen_done[pane] = its completionSeq');
}

async function p9(c: Ctx) {
  const { pg } = c;
  const cl = c.rec.names.claude;
  const t0 = Date.now();
  await sendPrompt(c, cl, ASK_PROMPT);
  const b = await statusFrame(c, cl, 'blocked', t0, 90_000);
  await pg.goto(`#/pane/${enc(cl)}`);
  const panel = await pg.until(`document.querySelectorAll('#chat-prompt .ask-opt').length >= 3`, 3000);
  // Claude Code appends its own options (type something, chat about this) after the 3 asked for
  const labels: string[] = await pg.ev(`[...document.querySelectorAll('#chat-prompt .ask-opt')].map((b) => (b.querySelector('.ask-opt-label') ?? b).textContent.trim())`);
  const asked = ['apple', 'banana', 'cherry'].every((f, i) => (labels[i] ?? '').toLowerCase().includes(f));
  guard(c.rec, cl);
  const opt = await pg.at(`document.querySelectorAll('#chat-prompt .ask-opt')[1]`);
  const tt = Date.now();
  await pg.tap(opt.x, opt.y);
  await sleep(100);
  await pg.tap(opt.x, opt.y);
  await sleep(1500);
  const posts = pg.posts(tt, `/api/panes/${enc(cl)}/input`).map((q) => q.body);
  const unb = await waitFn(async () => (await paneOf(c, cl))?.agent?.status !== 'blocked', 10_000, 300);
  const sent = posts.map((p) => `{press:${p.press},expect_prompt:${p.expect_prompt ? `${String(p.expect_prompt).length}chars` : 'none'}}`);
  result(c, !b.timeout && !panel.timeout && asked && posts.length === 1 && posts[0].press === '2' && !!posts[0].expect_prompt && !unb.timeout,
    'P9', `blocked=${ms(b)},options=${labels.length}[${labels.join('|')}],posts=${sent.join('+') || 0},unblocked=${ms(unb)}`,
    "panel within 3s, options 1-3 = apple/banana/cherry (Claude adds its own after); option 2 tapped twice in 200ms -> exactly one POST {press:'2', expect_prompt}; unblocked within 10s");
}

/** wc-claude's transcript, for the chat items: a fresh wc-claude has none until a turn, so one goes first (P4-T2's prompt). */
async function ensureTranscript(c: Ctx): Promise<void> {
  const cl = c.rec.names.claude;
  const has = async () => (await api(c, 'GET', `/api/panes/${enc(cl)}/transcript`)).available === true;
  if (await has()) return;
  const t0 = Date.now();
  await sendPrompt(c, cl, OK_PROMPT);
  if ((await statusFrame(c, cl, 'done', t0, 90_000)).timeout) throw new Error('wc-claude never done');
  if ((await waitFn(has, 10_000, 300)).timeout) throw new Error('wc-claude has no transcript after a turn');
}

async function p11(c: Ctx) {
  const { pg } = c;
  const cl = c.rec.names.claude;
  await ensureTranscript(c);
  await pg.goto(BASE);
  await pg.goto(`#/pane/${enc(cl)}`); // a Claude pane opens on its chat
  const shown = await pg.until(`(() => { const l = document.getElementById('chat-log'); return !!l && l.style.display !== 'none' && l.querySelectorAll('.chat-item').length; })()`, 5000);
  const users0 = await pg.ev(`window.__wcFirst = document.querySelector('#chat-log .chat-item'), document.querySelectorAll('#chat-log .chat-user').length`);
  // a pane's chat is read-only (its composer is the terminal's): the message goes in through the API
  const readOnly = await pg.ev(`document.getElementById('pane-input').closest('.input-bar').style.display === 'none'`);
  await sendPrompt(c, cl, NOTE_PROMPT);
  const user = await pg.until(`document.querySelectorAll('#chat-log .chat-user').length === ${users0 + 1}`, 10_000, 200);
  const same = await pg.ev(`document.querySelector('#chat-log .chat-item') === window.__wcFirst`);
  const det = await pg.until(`document.querySelectorAll('#chat-log details.chat-result').length`, 90_000, 300);
  const [items0, top0] = await pg.ev(`(() => { const d = [...document.querySelectorAll('#chat-log details.chat-result')].pop(); d.open = true; window.__wcDet = d;
    const l = document.getElementById('chat-log'); l.scrollTop = l.scrollHeight - l.clientHeight - 200; return [l.querySelectorAll('.chat-item').length, l.scrollTop]; })()`);
  const app = await pg.until(`document.querySelectorAll('#chat-log .chat-item').length > ${items0}`, 90_000, 200);
  const [open, top1] = await pg.ev(`[window.__wcDet.open && document.contains(window.__wcDet), document.getElementById('chat-log').scrollTop]`);
  // the view toggle is Chat | Term: a tap on each segment, checked by what the drawer shows
  const shows = (id: string) => `document.querySelector('.agent-drawer #${id}')?.style.display !== 'none'`;
  await pg.tapEl(`document.querySelector('#btn-view-toggle [data-mode="terminal"]')`);
  const term = await pg.until(`${shows('terminal-output')} && !(${shows('chat-log')})`, 2000);
  await pg.tapEl(`document.querySelector('#btn-view-toggle [data-mode="chat"]')`);
  const chat = await pg.until(`${shows('chat-log')} && !(${shows('terminal-output')})`, 2000);
  result(c, !shown.timeout && readOnly && !user.timeout && same && !det.timeout && !app.timeout && open && Math.abs(top1 - top0) <= 1 && !term.timeout && !chat.timeout,
    'P11', `chat=${ms(shown)},readOnly=${readOnly},userAdded=${ms(user)},firstNodeKept=${same},result=${ms(det)},append=${ms(app)},detailsOpen=${open},scrollDelta=${top1 - top0},toggle=${!term.timeout && !chat.timeout}`,
    'chat within 5s, no composer in it; a message adds 1 .chat-user, first node kept; an open tool result stays open and scrollTop holds (+-1px) across an append; the view toggle switches to the terminal and back');
}

/** P10-T2: from wc-claude in chat, straight to #/pane/<wc-shell> (no transcript): its server watch is the terminal's,
 *  so with the socket up (no polling) a line wc-shell prints reaches #term-live within 3s. */
async function p10t2(c: Ctx) {
  const { pg, rec } = c;
  const { claude: cl, shell } = rec.names;
  await ensureTranscript(c);
  await pg.goto(BASE);
  await pg.goto(`#/pane/${enc(cl)}`);
  const chat = await pg.until(`(() => { const l = document.getElementById('chat-log'); return !!l && l.style.display !== 'none'; })()`, 5000);
  if (chat.timeout) throw new Error('wc-claude not shown in chat');
  const t0 = Date.now();
  await pg.ev(`location.hash = ${js(`#/pane/${enc(shell)}`)}`);
  if ((await pg.until(`document.getElementById('term-live')?.textContent.includes('wc-A')`, 5000)).timeout) throw new Error("wc-shell's screen not shown");
  await sleep(1000);
  const watch = pg.wsSent.filter((f) => f.t >= t0 && /"type":"(un)?watch_/.test(f.payload)).map((f) => JSON.parse(f.payload).type);
  const connected = await pg.ev(`document.getElementById('conn-dot').classList.contains('connected')`);
  const mark = `wc-live-${Date.now() % 100000}`;
  mutate(rec, shell, ['pane', 'run', shell, `# ${mark}`]);
  const live = await pg.until(`document.getElementById('term-live').textContent.includes(${js(mark)})`, 3000);
  result(c, connected && !live.timeout, 'P10-T2', `connected=${connected},watchesSent=${watch.join('+') || 'none'},marker=${ms(live)}`,
    "from wc-claude's chat to #/pane/<wc-shell>: a line wc-shell prints shows in #term-live within 3s (the socket up, so no polling)");
  await pg.goto(BASE);
}

async function p15t2(c: Ctx) {
  const { pg } = c;
  const cl = c.rec.names.claude;
  await pg.goto(`#/pane/${enc(cl)}`);
  // rename through the UI (⋮ → Rename…): the POST answers ok, a "Renamed" toast shows, herdr has the new name.
  // (The topbar shows the agent kind, not herdr's agent name, on legacy and S0 alike.)
  guard(c.rec, cl);
  await pg.tapEl(`document.getElementById('btn-agent-menu')`);
  await pg.tapEl(`document.getElementById('am-rename')`);
  await pg.ev(`document.getElementById('rn-name').value = 'wc-renamed'`);
  const save = await pg.at(`document.getElementById('rn-save')`);
  const tr = Date.now(); // right before the tap: a fast response still counts
  await pg.tap(save.x, save.y);
  // the toast and herdr's name, polled side by side within the same 3s; the herdr CLI call is synchronous,
  // so its answer counts only if it came back by the deadline
  const deadline = tr + 3000;
  const [toast, named] = await Promise.all([
    pg.until(`[...document.querySelectorAll('.toast')].some((t) => /Renamed/.test(t.textContent))`, deadline - Date.now()),
    waitFn(() => herdr(['agent', 'get', cl]).agent?.name === 'wc-renamed' && Date.now() <= deadline, deadline - Date.now(), 200),
  ]);
  const ok = pg.resps.find((x) => x.t >= tr && x.url.endsWith(`/api/panes/${enc(cl)}/rename`))?.status;
  const r = { timeout: toast.timeout || named.timeout || ok !== 200, ms: Date.now() - tr };
  result(c, !r.timeout, 'P15-T2', `renamePost=${ok},toast=${ms(toast)},herdrName=${ms(named)}`,
    "UI rename: POST ok, a 'Renamed' toast and herdr's agent name wc-renamed within 3s");
  await pg.goto(BASE);
}

// ── runner ───────────────────────────────────────────────────────────────────

interface Item { id: string; tier: 1 | 2; manual?: boolean; needs?: string[]; run: (c: Ctx) => Promise<void> }
const ITEMS: Item[] = [
  { id: 'P2', tier: 1, run: p2 }, // first: the profile is fresh and the first load carried ?token=
  { id: 'P8', tier: 1, needs: ['less'], run: p8 }, // early: Chrome caps history.length at 50
  { id: 'P1', tier: 1, run: p1 },
  { id: 'P17', tier: 1, run: p17 },
  { id: 'P16', tier: 1, run: p16 },
  { id: 'P7', tier: 1, needs: ['less'], run: p7 },
  { id: 'P18', tier: 1, needs: ['less', 'probe'], run: p18 },
  { id: 'W1', tier: 1, needs: ['less'], run: w1 },
  { id: 'W2', tier: 1, needs: ['rowstop'], run: w2 }, // needs: setup's workspace, which it opens its own tab in
  { id: 'P20', tier: 1, run: p20 },
  { id: 'M1', tier: 1, needs: ['less'], run: m1 },
  { id: 'M2', tier: 1, needs: ['less'], run: m2 },
  { id: 'M3', tier: 1, needs: ['shell', 'less'], run: m3 },
  { id: 'S1', tier: 1, run: s1 },
  { id: 'P3', tier: 1, needs: ['less'], run: p3 },
  { id: 'P4-T1', tier: 1, needs: ['less'], run: p4t1 },
  { id: 'P15', tier: 1, needs: ['stop'], run: p15 },
  { id: 'P10', tier: 1, needs: ['shell', 'less'], run: p10 },
  { id: 'P14', tier: 1, needs: ['shell', 'less'], run: p14 },
  { id: 'P12', tier: 1, needs: ['shell'], run: p12 },
  { id: 'P13', tier: 1, run: p13 },
  { id: 'P6', tier: 1, needs: ['shell'], run: p6 }, // late: its lines reach wc-shell
  { id: 'P19', tier: 1, needs: ['shell'], run: p19 }, // last: it leaves a 1 typed in wc-shell
  // the headless wc-h1 (fake claude), in this order: H1 starts it, H7 restarts the preview
  { id: 'H1', tier: 1, needs: ['hl'], run: h1 },
  { id: 'H6', tier: 1, needs: ['hl'], run: h6 },
  { id: 'H2', tier: 1, needs: ['hl'], run: h2 },
  { id: 'H3', tier: 1, needs: ['hl'], run: h3 },
  { id: 'H10', tier: 1, needs: ['hl'], run: h10 },
  { id: 'H12', tier: 1, needs: ['hl'], run: h12 },
  { id: 'H13', tier: 1, needs: ['hl'], run: h13 },
  { id: 'H4', tier: 1, needs: ['hl'], run: h4 },
  { id: 'H5', tier: 1, needs: ['hl'], run: h5 },
  { id: 'H8', tier: 1, needs: ['hl'], run: h8 },
  { id: 'H9', tier: 1, needs: ['hl'], run: h9 },
  { id: 'H11', tier: 1, needs: ['hl'], run: h11 },
  { id: 'H14', tier: 1, needs: ['hl'], run: h14 },
  { id: 'H15', tier: 1, needs: ['hl'], run: h15 },
  { id: 'H16', tier: 1, needs: ['hl'], run: h16 },
  { id: 'H17', tier: 1, needs: ['hl'], run: h17 },
  { id: 'W3', tier: 1, needs: ['hl', 'rowstop'], run: w3 }, // wc-h1 running, and setup's workspace for its tab
  { id: 'W4', tier: 1, needs: ['hl', 'rowstop'], run: w4 }, // the same
  { id: 'H7', tier: 1, needs: ['hl'], run: h7 },
  { id: 'S2', tier: 1, needs: ['hl'], run: s2 }, // after H7: it restarts the preview too, twice
  { id: 'S3', tier: 1, run: s3 },
  { id: 'S4', tier: 1, run: s4 },
  { id: 'S5', tier: 1, run: s5 },
  ...['P2.old', 'P2.upgrade', 'P2.downgrade'].map((id): Item => ({ id, tier: 1, manual: true, run: (c) => p2Round(c, id) })),
  { id: 'P4-T2', tier: 2, needs: ['claude'], run: p4t2 },
  { id: 'P17-T2', tier: 2, needs: ['claude'], run: p17t2 },
  { id: 'P11', tier: 2, needs: ['claude'], run: p11 },
  { id: 'P10-T2', tier: 2, needs: ['claude', 'shell'], run: p10t2 },
  { id: 'P9', tier: 2, needs: ['claude'], run: p9 },
  { id: 'P15-T2', tier: 2, needs: ['claude'], run: p15t2 },
  { id: 'H-T2', tier: 2, needs: ['hl2'], run: ht2 },
];
// two PRs each adding a check can take the same id (their functions' same name already stops node: "has already been
// declared"): --only would run both under it, and a result would name either
const TWICE = ITEMS.map((i) => i.id).filter((id, n, all) => all.indexOf(id) !== n);
if (TWICE.length) throw new Error(`tools/e2e.ts: more than one check is ${TWICE.join(', ')}: give each its own id`);

async function readBuild(base: string): Promise<Ctx['build']> {
  const index = await (await fetch(`${base}/`)).text();
  const sw = await (await fetch(`${base}/sw.js`)).text();
  // the asset list: STATIC_ASSETS = [...], else the first array of '/…' strings (a generated sw.js may inline it)
  const list = (sw.match(/STATIC_ASSETS\s*=\s*\[([^\]]*)\]/) ?? sw.match(/\[((?:\s*["']\/[^"']*["']\s*,?)+)\]/))?.[1] ?? '';
  return { vite: /src="\/assets\//.test(index), hash: index.match(/\/assets\/index-([\w-]+)\.js/)?.[1] ?? null,
    swName: sw.match(/['"](herdr-yoicks-[^'"]+)['"]/)?.[1] ?? '', assets: [...list.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]) };
}

/** lock → clean earlier runs → setup → body → teardown (also on SIGINT/SIGTERM) → unlock. */
async function locked(base: string, body: (c: Ctx) => Promise<void>, needs: Set<string>, gonogo = false): Promise<Ctx> {
  const port = new URL(base).port || '80';
  if (port === PROD_PORT) throw env(`refusing ${base}: port ${PROD_PORT} is production`);
  const tokenFile = path.join(previewDir(port), 'state', 'token');
  if (!fs.existsSync(tokenFile)) throw env(`no token at ${tokenFile} (start the preview with \`preview start\`)`);
  if (!(await fetch(`${base}/healthz`).then((r) => r.ok, () => false))) throw env(`no preview answering at ${base}`);
  const unlock = await lock();
  const pv = readPreview(port);
  if (pv?.herdr !== (PRIV_AT_START ? PRIV_SOCK : undefined)) {
    unlock();
    throw env(`the preview on ${port} runs on ${pv ? (pv.herdr ? 'the private herdr' : 'the desktop herdr') : 'no record'} and this root on the other: start it again (preview start)`);
  }
  teardownAll();
  const dir = path.join(E2E_ROOT, 'run', String(Date.now()));
  fs.mkdirSync(dir, { recursive: true });
  const c: Ctx = { base, port, token: fs.readFileSync(tokenFile, 'utf8').trim(), preview: readPreview(port), failures: 0, out: [],
    rec: { dir, base, gonogo: gonogo ? { pid: process.pid, start: procStart(process.pid)! } : undefined,
      workspaces: [], tabs: [], panes: [], reported: [], names: {} }, pg: null!, build: null! };
  save(c.rec);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    c.pg?.proc?.kill('SIGKILL');
    try { teardown(dir); teardownAll(); } finally { unlock(); }
  };
  const onSignal = () => { console.log('interrupted: tearing down'); finish(); process.exit(130); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    c.build = await readBuild(base);
    await setup(c, needs);
    await body(c);
  } finally {
    finish();
  }
  return c;
}

async function check(o: Record<string, any>): Promise<number> {
  const tiers = new Set(String((o.tier ?? ['1']).join(',')).split(',').map(Number));
  const only = o.only ? new Set(String(o.only).split(',')) : null;
  let items = ITEMS.filter((i) => (only ? only.has(i.id) : tiers.has(i.tier) && !i.manual));
  if (only) for (const id of only) if (!ITEMS.some((i) => i.id === id)) throw new Error(`unknown item ${id}`);
  const at = (id: string) => { const i = items.findIndex((x) => x.id === id); if (i < 0) throw new Error(`no item ${id} in this run`); return i; };
  if (o.from) items = items.slice(at(o.from));
  if (o.until) items = items.slice(0, at(o.until));
  const needs = new Set(items.flatMap((i) => i.needs ?? []));
  const c = await locked(o.base, async (c) => {
    c.pg = await openPage(c, o.profile);
    await loadApp(c);
    for (const item of items) {
      for (let attempt = 1; ; attempt++) {
        const mark = c.out.length;
        const fails = c.failures;
        try { await item.run(c); } catch (e) {
          result(c, false, item.id, `${e instanceof EnvError ? 'ENV:' : 'error:'}${(e as Error).message}`, 'item threw');
        }
        if (item.tier === 2 && attempt === 1 && c.failures > fails) {
          console.log(`RETRY ${item.id}: ${c.out.slice(mark).join(' | ')}`);
          c.out.length = mark;
          c.failures = fails;
          continue;
        }
        for (const l of c.out.slice(mark)) console.log(l);
        break;
      }
    }
    if (c.pg.refused.length) {
      result(c, false, 'GUARD', `refused=${c.pg.refused.length}`, 'the page made no request the guard refused');
      console.log(c.out.at(-1));
    }
  }, needs);
  console.log(`${c.failures} failure(s)`);
  return c.failures;
}

/** A process's start time (/proc/<pid>/stat field 22): with the pid, an identity a reused pid can't fake. Linux only. */
function procStart(pid: number): string | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null; // fields 3.. follow the "(comm)" field
  } catch { return null; }
}

async function gonogo(o: Record<string, any>): Promise<number> {
  if (!procStart(process.pid)) throw env('go/no-go needs Linux /proc (block checks the holder by pid + start time)');
  await locked(o.base, async (c) => {
    const cl = c.rec.names.claude;
    const t0 = Date.now();
    await sendPrompt(c, cl, ASK_PROMPT);
    const b = await waitFn(async () => (await paneOf(c, cl))?.agent?.status === 'blocked', 90_000, 1000);
    if (b.timeout) throw env('wc-claude not blocked by the P9 prompt');
    console.log(`go/no-go ready (${Date.now() - t0}ms): wc-less ${c.rec.names.less}, blocked wc-claude ${cl}.`);
    console.log('B5: `node tools/e2e.ts block`. Holding until SIGINT/SIGTERM, then tearing down.');
    await new Promise(() => setInterval(() => {}, 1 << 30)); // until a signal: its handler tears down and exits
  }, new Set(['less', 'claude']), true);
  return 0;
}

function block(): number {
  if (!procStart(process.pid)) throw env('block needs Linux /proc (it checks the go/no-go holder by pid + start time)');
  const runs = path.join(E2E_ROOT, 'run');
  const rec: Rec | undefined = (fs.existsSync(runs) ? fs.readdirSync(runs) : [])
    .map((d) => { try { return JSON.parse(fs.readFileSync(path.join(runs, d, 'e2e.json'), 'utf8')); } catch { return null; } })
    // only the run whose setup --gonogo still holds it (same pid AND start time), never a stale record
    .find((r) => typeof r?.gonogo?.pid === 'number' && !!r.gonogo.start && procStart(r.gonogo.pid) === r.gonogo.start);
  if (!rec?.names.less) throw env('no active go/no-go run (start `setup --gonogo` first)');
  if (spawnSync('flock', ['-n', LOCK, 'true']).status === 0) throw env('run without lock');
  mutate(rec, rec.names.less, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', 'blocked', rec.names.less]);
  console.log(`wc-less ${rec.names.less} reported blocked`);
  return 0;
}

// ── shots: the PR screenshots (tools/shots-fixture.ts's screens, web/src/shots.tsx's components; see the header) ──

const SHOTS_PORT = 8397;

/** In a page: how many pixels of two PNGs (base64) differ, and the diff as a PNG: the after dimmed, magenta within 2 px
 *  of each pixel that differs (seen even when the comment shows it at a third of its size). Chrome decodes them. */
const DIFF_JS = `async (b, a) => {
  const load = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); return i; };
  const [x, y] = await Promise.all([load(b), load(a)]);
  const w = Math.max(x.width, y.width), h = Math.max(x.height, y.height);
  const canvas = (i, alpha) => { const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#000'; g.fillRect(0, 0, w, h); g.globalAlpha = alpha;
    g.drawImage(i, 0, 0); return { c, g, d: g.getImageData(0, 0, w, h) }; };
  const p = canvas(x, 1).d.data, q = canvas(y, 1).d.data, out = canvas(y, 0.3), o = out.d.data;
  const m = new Uint8Array(w * h);
  let n = 0;
  for (let i = 0, k = 0; i < m.length; i++, k += 4) if (p[k] !== q[k] || p[k + 1] !== q[k + 1] || p[k + 2] !== q[k + 2]) { m[i] = 1; n++; }
  for (let i = 0; i < m.length; i++) if (m[i]) {
    const x0 = i % w, y0 = (i - x0) / w;
    for (let y1 = Math.max(0, y0 - 2); y1 <= Math.min(h - 1, y0 + 2); y1++) for (let x1 = Math.max(0, x0 - 2); x1 <= Math.min(w - 1, x0 + 2); x1++) {
      const k = (y1 * w + x1) * 4; o[k] = 255; o[k + 1] = 0; o[k + 2] = 255;
    }
  }
  out.g.putImageData(out.d, 0, 0);
  return { pixels: n, png: out.c.toDataURL('image/png').slice('data:image/png;base64,'.length) };
}`;

const SIZES = [
  { id: 'phone', metrics: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } },
  { id: 'pc', metrics: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false } },
  // the narrowest phone, for the components that ask for it (shots.tsx's sizes); its name ends as a phone's: the viewer
  // shows those at 2x
  { id: 'narrow-phone', metrics: { width: 320, height: 640, deviceScaleFactor: 2, mobile: true } },
  // a short PC window (one snapped to the top half of a 1080p screen, under the browser's bars), for the full screens
  // that ask for it (shots-fixture.ts's scenes' sizes): a Desk's column runs past its bottom
  { id: 'pc-short', metrics: { width: 1280, height: 420, deviceScaleFactor: 1, mobile: false } },
];

/** A bridge's stand-in over the fixture, loopback only: its reads, a /ws that sends the State once, and the web build
 *  use() last chose (but sw.js: a service worker would only add a step). Writes answer ok and change nothing (a Desk's
 *  ■ also gives the fixture's `restore` back): a component that needs another State makes it (web/src/shots.tsx). One
 *  server for both builds, on SHOTS_PORT in every run: the origin shows on screen (Settings' Bridge URL). */
async function fixtureServer(): Promise<{ url: string; use: (dist: string) => void; close: () => void }> {
  const f = await import('./shots-fixture.ts');
  const { state } = f;
  let root = '';
  let entry = '';
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
    '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
  const send = (res: http.ServerResponse, status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(body);
  };
  const json = (res: http.ServerResponse, body: unknown) => send(res, 200, 'application/json', js(body));
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const p = u.pathname;
    let m: RegExpMatchArray | null;
    if (p === '/api/state') return json(res, state);
    if ((m = p.match(/^\/api\/panes\/([^/]+)\/read$/))) {
      const ansi = f.screen(decodeURIComponent(m[1]));
      return json(res, { ansi, text: ansi.replace(/\u001b\[[0-9;]*m/g, ''), appScroll: false });
    }
    if ((m = p.match(/^\/api\/panes\/([^/]+)\/question$/))) return json(res, f.questions[decodeURIComponent(m[1])] ?? { id: '' }); // none: its screen's
    if ((m = p.match(/^\/api\/panes\/([^/]+)\/question$/))) return json(res, f.questions[decodeURIComponent(m[1])] ?? { id: '' }); // none: its screen's
    if ((m = p.match(/^\/api\/panes\/([^/]+)\/transcript$/))) {
      const items = f.transcripts[decodeURIComponent(m[1])];
      return json(res, !items ? { available: false } : u.searchParams.has('after') ? { available: true, sessionId: 's1', items: [], cursor: 1 }
        : { available: true, sessionId: 's1', items, cursor: 1, reset: true });
    }
    if (/^\/api\/orchestrators\/[^/]+\/rules$/.test(p) && req.method === 'GET') return json(res, f.rules);
    if ((m = p.match(/^\/api\/orchestrators\/([^/]+)\/activity$/)) && req.method === 'GET') return json(res, f.activity[decodeURIComponent(m[1])] ?? { events: [], more: false });
    if (/^\/api\/orchestrators\/[^/]+\/interrupt$/.test(p)) return json(res, { ok: true, restore: f.restore }); // ■: the message just sent, back
    if (p === '/api/config' && req.method === 'GET') return json(res, f.config);
    if (p.startsWith('/api/')) return req.method === 'GET' ? send(res, 404, 'application/json', js({ error: { code: 'not_found', message: p } })) : json(res, { ok: true });
    // the entry script under a fixed name: the app shows its file's hash (BUILD), which any code change changes
    if (p === '/' || p === '/index.html') {
      const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
      entry = html.match(/\/assets\/[\w-]+-[\w-]{8}\.js/)?.[0] ?? '';
      return send(res, 200, 'text/html', entry ? html.replace(entry, '/assets/index-shots000.js') : html);
    }
    const file = path.join(root, p === '/assets/index-shots000.js' ? entry : p);
    if (p === '/sw.js' || !file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return send(res, 404, 'text/plain', 'not found');
    send(res, 200, types[path.extname(file)] ?? 'application/octet-stream', fs.readFileSync(file));
  });
  server.on('upgrade', (req, sock) => { // the handshake, then the State once; what the page sends is read and dropped
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const body = Buffer.from(js({ type: 'state', state }));
    const n = body.length;
    const head = n < 126 ? [0x81, n] : n < 65536 ? [0x81, 126, n >> 8, n & 255] : [0x81, 127, 0, 0, 0, 0, n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
    sock.write(Buffer.concat([Buffer.from(head), body]));
    sock.on('data', () => {});
    sock.on('error', () => {});
  });
  // a fixed port: the origin is on screen, and the gate compares a screen's bytes across runs (the digest the
  // comment shows against the one the label's run gets), so a port of the run's own would change them
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(SHOTS_PORT, '127.0.0.1', r); })
    .catch((e) => { throw env(`shots: 127.0.0.1:${SHOTS_PORT}: ${e.code ?? e} (another shots run?)`); });
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    use: (dist) => { root = path.resolve(dist); },
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

/** Each component's own PNG where a build doesn't draw it (one from before shots.tsx, or from before the component
 *  came): a 1x1 one, which the diff shows against the other side's. */
const NO_SHOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

/** In a component's page (web/src/shots.tsx): its box ([data-shot-clip], scrolled into view) with whatever it opened
 *  over the page (a menu's or a popover's dropdown, Mantine's), in whole pixels within the viewport; null: none. */
const BOX_JS = `(async () => {
  const e = document.querySelector('[data-shot-clip]');
  if (!e) return null;
  // a box past the window's bottom (Settings' lower sections on a phone): this page's body scrolls to it, as the app's
  // never does (style.css: overflow clip)
  document.body.style.overflow = 'hidden';
  e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const bs = [e, ...document.querySelectorAll('.mantine-Popover-dropdown, .mantine-Menu-dropdown')].map((x) => x.getBoundingClientRect()).filter((b) => b.width && b.height);
  const x = Math.max(0, Math.floor(Math.min(...bs.map((b) => b.left)))), y = Math.max(0, Math.floor(Math.min(...bs.map((b) => b.top))));
  const w = Math.min(innerWidth, Math.ceil(Math.max(...bs.map((b) => b.right)))) - x, h = Math.min(innerHeight, Math.ceil(Math.max(...bs.map((b) => b.bottom)))) - y;
  return w > 0 && h > 0 ? { x: x + scrollX, y: y + scrollY, width: w, height: h, scale: 1 } : null;
})()`;

/** `shots --serve DIR`: the stand-in over a build of DIR, for a look by hand (the components' catalog at #/shot), until Ctrl+C. */
async function serveShots(dist: string): Promise<number> {
  if (!fs.existsSync(path.join(dist, 'index.html'))) throw env(`no index.html in ${dist} (pnpm exec vite build --mode shots)`);
  const server = await fixtureServer();
  server.use(dist);
  console.log(`the fixture over ${dist}: ${server.url}/?token=shots#/shot (the components; #/desk/personal… the app). Ctrl+C stops it`);
  await new Promise<void>((r) => process.once('SIGINT', () => r()));
  server.close();
  return 0;
}

async function shots(o: Record<string, any>): Promise<number> {
  if (o.serve) return serveShots(o.serve);
  if (!o.after || !o.out) throw new Error('shots needs --after DIR and --out DIR (and --before DIR to compare), or --serve DIR');
  const { T0, scenes } = await import('./shots-fixture.ts');
  const only = o.only ? new Set(String(o.only).split(',')) : null;
  // a frozen clock that still moves with the page's own time (timers run), and nothing animated
  const init = `(() => { const T = ${T0 + 30_000}, p0 = performance.now(), R = Date;
    class D extends R { constructor(...a) { super(...(a.length ? a : [T + performance.now() - p0])); } static now() { return T + performance.now() - p0; } }
    globalThis.Date = D;
    document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style');
      s.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}';
      document.head.append(s); }); })()`;
  const out = path.resolve(o.out);
  fs.mkdirSync(out, { recursive: true });
  const sides = [['before', o.before], ['after', o.after]].filter(([, d]) => d) as Array<[string, string]>;
  for (const [, d] of sides) if (!fs.existsSync(path.join(d, 'index.html'))) throw env(`no index.html in ${d} (pnpm exec vite build --mode shots)`);
  const fonts = await fontsConf();
  const server = await fixtureServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoicks-shots-'));
  const chrome = startChrome(dir, ['--hide-scrollbars', '--disable-gpu', '--disable-partial-raster',
    '--blink-settings=primaryPointerType=4,primaryHoverType=2,availablePointerTypes=4,availableHoverTypes=2'], fonts);
  const proc = chrome.proc;
  let cdp: Cdp | null = null;
  try {
    cdp = await connectCdp(await chrome.url);
    const c = cdp;
    type Ev = (expression: string) => Promise<any>;
    type Send = (method: string, params?: object) => Promise<any>;
    /** `hash` of the build in use (server.use) at `size`, in a browser context of its own (the app keeps seen-done, the
     *  last Desk, drafts in localStorage); `then` reads the page before the context goes. */
    const page = async <T>(size: typeof SIZES[number], hash: string, then: (S: Send, ev: Ev) => Promise<T>): Promise<T> => {
      const { browserContextId } = await c.send('Target.createBrowserContext');
      try {
        const { targetId } = await c.send('Target.createTarget', { url: 'about:blank', browserContextId });
        const { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
        const S: Send = (method, params = {}) => c.send(method, params, sessionId);
        const ev: Ev = async (expression) => (await S('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
        await S('Page.enable');
        await S('Page.addScriptToEvaluateOnNewDocument', { source: init });
        await S('Emulation.setTimezoneOverride', { timezoneId: 'UTC' });
        await S('Emulation.setLocaleOverride', { locale: 'en-US' });
        await S('Emulation.setDeviceMetricsOverride', size.metrics);
        await S('Emulation.setTouchEmulationEnabled', size.metrics.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        await S('Page.navigate', { url: `${server.url}/?token=shots${hash}` });
        return await then(S, ev);
      } finally {
        await c.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
      }
    };
    /** The fonts, the images and two frames, then the CJK text the page shows (from its State, a transcript, a screen…; a
     *  field's value and placeholder too, which innerText leaves out) drawn as characters: shot as boxes, it is no shot of it. */
    const settle = async (ev: Ev, name: string): Promise<void> => {
      await ev(`document.fonts.ready.then(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))))
        .then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))`);
      await sleep(300);
      const cjk = String(await ev("document.body.innerText + [...document.querySelectorAll('textarea, input')].map((e) => ' ' + e.value + ' ' + e.placeholder).join('')")).match(CJK)?.join('') ?? '';
      const drawn = cjk ? await ev(cjkDrawn(cjk)) : 'ok';
      if (drawn !== 'ok') throw env(`shots: ${name}: ${drawn}: it would be shot as boxes${fonts ? ` (fontconfig: ${fonts})` : ' (no CJK font: see CJK_FONT)'}`);
    };
    const capture = async (S: Send, clip?: object): Promise<Buffer> => Buffer.from((await S('Page.captureScreenshot', { format: 'png', ...(clip && { clip }) })).data, 'base64');
    /** A full screen: the app on `scene`'s route, once its `ready` holds (10 s at most). */
    const screen = (scene: typeof scenes[number], size: typeof SIZES[number]) => page(size, scene.hash, async (S, ev) => {
      const ready = !(await waitFn(() => ev(`(() => { try { return !!(${scene.ready}); } catch { return false; } })()`), 10_000)).timeout;
      await settle(ev, `${scene.name}-${size.id}`);
      return { png: await capture(S), ready };
    });
    /** A component alone (web/src/shots.tsx's #/shot/<name>), once its page says it is drawn (10 s at most). */
    const component = (name: string, size: typeof SIZES[number]) => page(size, `#/shot/${name}`, async (S, ev) => {
      const ready = (await waitFn(() => ev('document.body.dataset.shot'), 10_000)).v === 'ready';
      if (ready) await settle(ev, `${name}-${size.id}`);
      const box = ready ? await ev(BOX_JS) : null;
      return box ? { png: await capture(S, box), ready: true } : { png: NO_SHOT, ready: false };
    });
    // the components each build draws alone (shots.tsx's list, at #/shot); none in a build from before them
    type Listed = Array<{ name: string; sizes: string[] }>;
    const listed: Record<string, Listed | null> = {};
    for (const [side, d] of sides) {
      server.use(d);
      listed[side] = await page(SIZES[0], '#/shot', async (_S, ev) =>
        (await waitFn(() => ev("document.body.dataset.shot === 'index'"), 10_000)).timeout ? null : ev('window.shotList'));
    }
    if (!listed.after) throw env(`${o.after} draws no components alone: build it with \`pnpm exec vite build --mode shots\``);
    // what is shot: each full screen on a phone and a PC (or at its own sizes), each component at its sizes (the after side's list)
    const jobs = [
      ...scenes.filter((s) => !only || only.has(s.name)).flatMap((scene) => SIZES.filter((z) => (scene.sizes ?? ['phone', 'pc']).includes(z.id))
        .map((size) => ({ name: `${scene.name}-${size.id}`, kind: 'screen' as const, size, shoot: () => screen(scene, size) }))),
      ...listed.after.filter((s) => !only || only.has(s.name)).flatMap((s) => SIZES.filter((z) => s.sizes.includes(z.id))
        .map((size) => ({ name: `${s.name}-${size.id}`, kind: 'part' as const, size, has: (side: string) => !!listed[side]?.some((x) => x.name === s.name),
          shoot: () => component(s.name, size) }))),
    ];
    const names = jobs.map((j) => j.name);
    // a scene's size no SIZES has would drop it from the shots unsaid
    const size = scenes.flatMap((s) => s.sizes ?? []).find((id) => !SIZES.some((z) => z.id === id));
    if (size) throw new Error(`shots: no size ${size} (tools/shots-fixture.ts's scenes, e2e.ts's SIZES)`);
    const bad = names.find((n, i) => !/^[a-z0-9-]{1,64}$/.test(n) || names.indexOf(n) !== i);
    if (bad) throw new Error(`shots: ${bad} is twice or not [a-z0-9-] (tools/shots-fixture.ts, web/src/shots.tsx)`);
    /** An expression's value in a blank page of its own. */
    const inPage = async (expression: string) => {
      const { browserContextId } = await c.send('Target.createBrowserContext');
      try {
        const { targetId } = await c.send('Target.createTarget', { url: 'about:blank', browserContextId });
        const { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
        const r = await c.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
        if (!r.result?.value) throw new Error(`in page: ${r.exceptionDetails?.exception?.description ?? 'no result'}`);
        return r.result.value;
      } finally {
        await c.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
      }
    };
    const diff = async (before: Buffer, after: Buffer): Promise<{ pixels: number; png: Buffer }> => {
      const v = await inPage(`(${DIFF_JS})(${js(before.toString('base64'))}, ${js(after.toString('base64'))})`);
      return { pixels: v.pixels, png: Buffer.from(v.png, 'base64') };
    };
    // the diff's own check, each run: two 8x8 PNGs one level apart at (1,1) give 1 pixel, magenta to (3,3), not (4,4)
    const probe = await inPage(`(async () => {
      const png = (c1) => { const c = document.createElement('canvas'); c.width = c.height = 8; const g = c.getContext('2d');
        g.fillStyle = '#123456'; g.fillRect(0, 0, 8, 8); g.fillStyle = c1; g.fillRect(1, 1, 1, 1); return c.toDataURL('image/png').slice(22); };
      const r = await (${DIFF_JS})(png('#123456'), png('#123457'));
      const i = new Image(); i.src = 'data:image/png;base64,' + r.png; await i.decode();
      const c = document.createElement('canvas'); c.width = c.height = 8; const g = c.getContext('2d'); g.drawImage(i, 0, 0);
      const at = (x, y) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)].join(',');
      return { pixels: r.pixels, near: at(3, 3), far: at(4, 4) };
    })()`);
    if (probe.pixels !== 1 || probe.near !== '255,0,255' || probe.far === '255,0,255') throw new Error(`the diff is broken: ${js(probe)}`);
    const manifest: Array<{ name: string; kind: 'screen' | 'part'; changed: boolean | null; notReady: string[]; pixels: number | null }> = [];
    for (const job of jobs) {
      // both sides shoot the same name, from the same fixture
      const got: Record<string, Buffer> = {};
      const notReady: string[] = [];
      for (const [side, d] of sides) {
        server.use(d);
        const r = 'has' in job && !job.has(side) ? { png: NO_SHOT, ready: false } : await job.shoot();
        fs.writeFileSync(path.join(out, `${job.name}.${side}.png`), r.png);
        got[side] = r.png;
        if (!r.ready) notReady.push(side);
      }
      const changed = got.before ? !got.before.equals(got.after) : null;
      let pixels: number | null = null;
      if (changed) {
        const d = await diff(got.before, got.after);
        fs.writeFileSync(path.join(out, `${job.name}.diff.png`), d.png);
        pixels = d.pixels;
      }
      manifest.push({ name: job.name, kind: job.kind, changed, notReady, pixels });
      console.log(`${changed === null ? 'shot   ' : changed ? 'CHANGED' : 'same   '} ${job.name}${changed ? ` (${pixels} px)` : ''}${notReady.length ? ` (not ready: ${notReady.join(', ')})` : ''}`);
    }
    fs.writeFileSync(path.join(out, 'manifest.json'), js({ shots: manifest }, null, 1));
    console.log(`${manifest.filter((s) => s.changed).length} of ${manifest.length} changed; ${out}`);
    return 0;
  } finally {
    cdp?.close();
    proc.kill('SIGKILL');
    server.close();
    await sleep(300);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<number> {
  const { values: o, positionals: [cmd, sub] } = parseArgs({ allowPositionals: true, options: {
    base: { type: 'string' }, tier: { type: 'string', multiple: true }, only: { type: 'string' }, from: { type: 'string' }, until: { type: 'string' }, profile: { type: 'string' },
    gonogo: { type: 'boolean' }, bin: { type: 'string' }, port: { type: 'string' }, 'web-dir': { type: 'string' }, 'fake-claude': { type: 'string' },
    before: { type: 'string' }, after: { type: 'string' }, out: { type: 'string' }, serve: { type: 'string' } } });
  if (cmd === 'shots') return shots(o);
  if (cmd === 'herdr') return herdrCmd(sub);
  if (cmd === 'preview') return previewCmd(sub, o);
  if (cmd === 'teardown') { const unlock = await lock(); try { teardownAll(); } finally { unlock(); } return 0; }
  if (cmd === 'block') return block();
  if (!o.base) throw new Error('--base is required');
  if (cmd === 'check') return check(o);
  if (cmd === 'setup' && o.gonogo) return gonogo(o);
  throw new Error('usage: see the header of tools/e2e.ts');
}

process.stdout.on('error', () => {}); // a closed stdout must not kill the run before its teardown
main().then((n) => process.exit(n), (e) => {
  console.log(e instanceof EnvError ? `ENV: ${e.message}` : `error: ${e.stack ?? e}`);
  process.exit(1);
});
