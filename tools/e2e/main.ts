#!/usr/bin/env node
/**
 * tools/e2e/: the headless-Chrome checks of the web UI (the gate before every deploy).
 * Dependency-free; run as `node tools/e2e/main.ts …` (Node >= 22.18 type stripping).
 *
 *   node tools/e2e/main.ts preview start --bin bin/yoicks [--port 8395] [--web-dir DIR] [--fake-claude BIN]
 *   node tools/e2e/main.ts preview stop [--port 8395]
 *   node tools/e2e/main.ts check --base http://127.0.0.1:8395 [--tier 1|2|1,2] [--only P10,P12] [--from ID | --until ID] [--profile DIR]
 *     (--from: that item and those after it; --until: the items before it. CI runs Tier 1 as both halves of one cut)
 *   node tools/e2e/main.ts setup --gonogo --base URL   # go/no-go: wc-less + a blocked wc-claude, held until SIGINT/SIGTERM
 *   node tools/e2e/main.ts block                       # go/no-go B5: report that wc-less as blocked
 *   node tools/e2e/main.ts teardown                    # clean every unfinished run
 *   node tools/e2e/main.ts herdr start|stop            # a private headless herdr for this E2E_ROOT
 *   node tools/e2e/main.ts shots --after DIR [--before DIR] --out DIR [--only screen-home,chat-user]   # the PR screenshots
 *   node tools/e2e/main.ts record SCRIPT.ts --out PAGE.html [--after DIR]   # a script's moves as a video in an HTML page
 *   node tools/e2e/main.ts shots --serve DIR           # the same stand-in, to look by hand: DIR's components at #/shot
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
 *
 * The modules: util (the root's paths, waits), herdr (its CLI, the guard, the run record, teardown, `herdr start|stop`),
 * lock, preview, cdp (Chrome and its pages), fonts, fixtures (a run's context and the panes its items need), probes (the
 * page expressions the items share), items/ (the checks by area: app, pane, desk, settings, headless, tier2), shots, record.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { openPage } from './cdp.ts';
import { type Ctx, paneOf, result, setup } from './fixtures.ts';
import { herdrCmd, mutate, type Rec, save, teardown, teardownAll } from './herdr.ts';
import { p1, p2, p2Round, p3, p4t1, p12, p13, p17 } from './items/app.ts';
import { p7, p8, p18, p20, w1, w2, w3, w4, w5 } from './items/desk.ts';
import {
  h1,
  h2,
  h3,
  h4,
  h5,
  h6,
  h7,
  h8,
  h9,
  h10,
  h11,
  h12,
  h13,
  h14,
  h15,
  h16,
  h17,
  h18,
  h19,
  h20,
} from './items/headless.ts';
import { g1, g2 } from './items/pages.ts';
import { m1, m2, m3, p6, p10, p14, p15, p19 } from './items/pane.ts';
import { p16, s1, s2, s3, s4, s5 } from './items/settings.ts';
import { ASK_PROMPT, ht2, p4t2, p9, p10t2, p11, p15t2, p17t2, sendPrompt } from './items/tier2.ts';
import { LOCK, lock } from './lock.ts';
import { previewCmd, readPreview } from './preview.ts';
import { loadApp } from './probes.ts';
import { record } from './record.ts';
import { shots } from './shots.ts';
import { E2E_ROOT, EnvError, env, PRIV_AT_START, PRIV_SOCK, PROD_PORT, previewDir, waitFn } from './util.ts';

interface Item {
  id: string;
  tier: 1 | 2;
  manual?: boolean;
  needs?: string[];
  run: (c: Ctx) => Promise<void>;
}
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
  { id: 'H18', tier: 1, needs: ['hl'], run: h18 },
  { id: 'H19', tier: 1, needs: ['hl', 'shell'], run: h19 },
  { id: 'H20', tier: 1, needs: ['hl'], run: h20 },
  { id: 'W3', tier: 1, needs: ['hl', 'rowstop'], run: w3 }, // wc-h1 running, and setup's workspace for its tab
  { id: 'W4', tier: 1, needs: ['hl', 'rowstop'], run: w4 }, // the same
  { id: 'W5', tier: 1, needs: ['hl'], run: w5 },
  { id: 'G2', tier: 1, needs: ['hl'], run: g2 },
  { id: 'H7', tier: 1, needs: ['hl'], run: h7 },
  { id: 'S2', tier: 1, needs: ['hl'], run: s2 }, // after H7: it restarts the preview too, twice
  { id: 'S3', tier: 1, run: s3 },
  { id: 'S4', tier: 1, run: s4 },
  { id: 'S5', tier: 1, run: s5 },
  { id: 'G1', tier: 1, run: g1 }, // last: it opens tabs of its own over the checks' page
  ...['P2.old', 'P2.upgrade', 'P2.downgrade'].map(
    (id): Item => ({ id, tier: 1, manual: true, run: (c) => p2Round(c, id) }),
  ),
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
if (TWICE.length) throw new Error(`tools/e2e: more than one check is ${TWICE.join(', ')}: give each its own id`);

async function readBuild(base: string): Promise<Ctx['build']> {
  const index = await (await fetch(`${base}/`)).text();
  const sw = await (await fetch(`${base}/sw.js`)).text();
  // the asset list: STATIC_ASSETS = [...], else the first array of '/…' strings (a generated sw.js may inline it)
  const list =
    (sw.match(/STATIC_ASSETS\s*=\s*\[([^\]]*)\]/) ?? sw.match(/\[((?:\s*["']\/[^"']*["']\s*,?)+)\]/))?.[1] ?? '';
  return {
    vite: /src="\/assets\//.test(index),
    hash: index.match(/\/assets\/index-([\w-]+)\.js/)?.[1] ?? null,
    swName: sw.match(/['"](herdr-yoicks-[^'"]+)['"]/)?.[1] ?? '',
    assets: [...list.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]),
  };
}

/** lock → clean earlier runs → setup → body → teardown (also on SIGINT/SIGTERM) → unlock. */
async function locked(base: string, body: (c: Ctx) => Promise<void>, needs: Set<string>, gonogo = false): Promise<Ctx> {
  const port = new URL(base).port || '80';
  if (port === PROD_PORT) throw env(`refusing ${base}: port ${PROD_PORT} is production`);
  const tokenFile = path.join(previewDir(port), 'state', 'token');
  if (!fs.existsSync(tokenFile)) throw env(`no token at ${tokenFile} (start the preview with \`preview start\`)`);
  if (
    !(await fetch(`${base}/healthz`).then(
      (r) => r.ok,
      () => false,
    ))
  )
    throw env(`no preview answering at ${base}`);
  const unlock = await lock();
  const pv = readPreview(port);
  if (pv?.herdr !== (PRIV_AT_START ? PRIV_SOCK : undefined)) {
    unlock();
    throw env(
      `the preview on ${port} runs on ${pv ? (pv.herdr ? 'the private herdr' : 'the desktop herdr') : 'no record'} and this root on the other: start it again (preview start)`,
    );
  }
  teardownAll();
  const dir = path.join(E2E_ROOT, 'run', String(Date.now()));
  fs.mkdirSync(dir, { recursive: true });
  const c: Ctx = {
    base,
    port,
    token: fs.readFileSync(tokenFile, 'utf8').trim(),
    preview: readPreview(port),
    failures: 0,
    out: [],
    rec: {
      dir,
      base,
      gonogo: gonogo ? { pid: process.pid, start: procStart(process.pid)! } : undefined,
      workspaces: [],
      tabs: [],
      panes: [],
      reported: [],
      names: {},
    },
    pg: null!,
    build: null!,
  };
  save(c.rec);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    c.pg?.proc?.kill('SIGKILL');
    try {
      teardown(dir);
      teardownAll();
    } finally {
      unlock();
    }
  };
  const onSignal = () => {
    console.log('interrupted: tearing down');
    finish();
    process.exit(130);
  };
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
  const tiers = new Set(
    String((o.tier ?? ['1']).join(','))
      .split(',')
      .map(Number),
  );
  const only = o.only ? new Set(String(o.only).split(',')) : null;
  let items = ITEMS.filter((i) => (only ? only.has(i.id) : tiers.has(i.tier) && !i.manual));
  if (only) for (const id of only) if (!ITEMS.some((i) => i.id === id)) throw new Error(`unknown item ${id}`);
  const at = (id: string) => {
    const i = items.findIndex((x) => x.id === id);
    if (i < 0) throw new Error(`no item ${id} in this run`);
    return i;
  };
  if (o.from) items = items.slice(at(o.from));
  if (o.until) items = items.slice(0, at(o.until));
  const needs = new Set(items.flatMap((i) => i.needs ?? []));
  const c = await locked(
    o.base,
    async (c) => {
      c.pg = await openPage(c, o.profile);
      await loadApp(c);
      for (const item of items) {
        for (let attempt = 1; ; attempt++) {
          const mark = c.out.length;
          const fails = c.failures;
          try {
            await item.run(c);
          } catch (e) {
            result(
              c,
              false,
              item.id,
              `${e instanceof EnvError ? 'ENV:' : 'error:'}${(e as Error).message}`,
              'item threw',
            );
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
    },
    needs,
  );
  console.log(`${c.failures} failure(s)`);
  return c.failures;
}

/** A process's start time (/proc/<pid>/stat field 22): with the pid, an identity a reused pid can't fake. Linux only. */
function procStart(pid: number): string | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null; // fields 3.. follow the "(comm)" field
  } catch {
    return null;
  }
}

async function gonogo(o: Record<string, any>): Promise<number> {
  if (!procStart(process.pid)) throw env('go/no-go needs Linux /proc (block checks the holder by pid + start time)');
  await locked(
    o.base,
    async (c) => {
      const cl = c.rec.names.claude;
      const t0 = Date.now();
      await sendPrompt(c, cl, ASK_PROMPT);
      const b = await waitFn(async () => (await paneOf(c, cl))?.agent?.status === 'blocked', 90_000, 1000);
      if (b.timeout) throw env('wc-claude not blocked by the P9 prompt');
      console.log(`go/no-go ready (${Date.now() - t0}ms): wc-less ${c.rec.names.less}, blocked wc-claude ${cl}.`);
      console.log('B5: `node tools/e2e/main.ts block`. Holding until SIGINT/SIGTERM, then tearing down.');
      await new Promise(() => setInterval(() => {}, 1 << 30)); // until a signal: its handler tears down and exits
    },
    new Set(['less', 'claude']),
    true,
  );
  return 0;
}

function block(): number {
  if (!procStart(process.pid)) throw env('block needs Linux /proc (it checks the go/no-go holder by pid + start time)');
  const runs = path.join(E2E_ROOT, 'run');
  const rec: Rec | undefined = (fs.existsSync(runs) ? fs.readdirSync(runs) : [])
    .map((d) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(runs, d, 'e2e.json'), 'utf8'));
      } catch {
        return null;
      }
    })
    // only the run whose setup --gonogo still holds it (same pid AND start time), never a stale record
    .find((r) => typeof r?.gonogo?.pid === 'number' && !!r.gonogo.start && procStart(r.gonogo.pid) === r.gonogo.start);
  if (!rec?.names.less) throw env('no active go/no-go run (start `setup --gonogo` first)');
  if (spawnSync('flock', ['-n', LOCK, 'true']).status === 0) throw env('run without lock');
  mutate(rec, rec.names.less, [
    'pane',
    'report-agent',
    '--source',
    'e2e',
    '--agent',
    'claude',
    '--state',
    'blocked',
    rec.names.less,
  ]);
  console.log(`wc-less ${rec.names.less} reported blocked`);
  return 0;
}

async function main(): Promise<number> {
  const {
    values: o,
    positionals: [cmd, sub],
  } = parseArgs({
    allowPositionals: true,
    options: {
      base: { type: 'string' },
      tier: { type: 'string', multiple: true },
      only: { type: 'string' },
      from: { type: 'string' },
      until: { type: 'string' },
      profile: { type: 'string' },
      gonogo: { type: 'boolean' },
      bin: { type: 'string' },
      port: { type: 'string' },
      'web-dir': { type: 'string' },
      'fake-claude': { type: 'string' },
      before: { type: 'string' },
      after: { type: 'string' },
      out: { type: 'string' },
      serve: { type: 'string' },
    },
  });
  if (cmd === 'shots') return shots(o);
  if (cmd === 'record') return record(sub, o);
  if (cmd === 'herdr') return herdrCmd(sub);
  if (cmd === 'preview') return previewCmd(sub, o);
  if (cmd === 'teardown') {
    const unlock = await lock();
    try {
      teardownAll();
    } finally {
      unlock();
    }
    return 0;
  }
  if (cmd === 'block') return block();
  if (!o.base) throw new Error('--base is required');
  if (cmd === 'check') return check(o);
  if (cmd === 'setup' && o.gonogo) return gonogo(o);
  throw new Error('usage: see the header of tools/e2e/main.ts');
}

process.stdout.on('error', () => {}); // a closed stdout must not kill the run before its teardown
main().then(
  (n) => process.exit(n),
  (e) => {
    console.log(e instanceof EnvError ? `ENV: ${e.message}` : `error: ${e.stack ?? e}`);
    process.exit(1);
  },
);
