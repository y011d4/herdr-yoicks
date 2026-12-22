import fs from 'node:fs';
import path from 'node:path';
import type { Page } from './cdp.ts';
import { guard, herdr, mutate, type Rec, record, save } from './herdr.ts';
import { accountName, checkAccount, orchConfig, type Preview, pinnedAccount } from './preview.ts';
import { E2E_ROOT, enc, env, js, WORK, waitFn } from './util.ts';

export interface Ctx {
  base: string;
  port: string;
  token: string;
  rec: Rec;
  pg: Page;
  preview: Preview | null;
  build: { vite: boolean; hash: string | null; swName: string; assets: string[] };
  failures: number;
  out: string[];
}

export async function api(c: Ctx, method: string, p: string, body?: object): Promise<any> {
  const r = await fetch(c.base + p, {
    method,
    headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
    body: body && js(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${js(j)}`);
  return j;
}
export const allPanes = (st: any): any[] => st.workspaces.flatMap((w: any) => w.tabs.flatMap((t: any) => t.panes));
export const paneOf = async (c: Ctx, id: string) =>
  allPanes(await api(c, 'GET', '/api/state')).find((p) => p.paneId === id);
export const screen = (id: string): string =>
  String(herdr(['pane', 'read', id, '--source', 'visible', '--format', 'text']));

export function result(c: Ctx, ok: boolean, id: string, measured: string, cond: string): void {
  const line = `${ok ? 'PASS' : 'FAIL'} ${id} ${measured.replace(/\s+/g, '_') || '-'} ${cond}`;
  c.out.push(line);
  if (!ok) c.failures++;
}

export async function newTab(c: Ctx, ws: string, label: string): Promise<string> {
  const r = herdr(['tab', 'create', '--workspace', ws, '--cwd', WORK, '--label', label, '--no-focus']);
  record(c.rec, { tab: r.tab.tab_id, pane: r.root_pane.pane_id }, label.slice(3));
  return r.root_pane.pane_id;
}

/** A just-started claude: accept the folder-trust prompt if it shows, then wait until it is idle. The prompt's
 *  default is "No, exit" (Enter alone would quit), so Enter goes only once the cursor is on "Yes, I trust…". */
async function agentReady(c: Ctx, pane: string, ms: number): Promise<void> {
  const r = await waitFn(
    async () => {
      const st = (await paneOf(c, pane))?.agent?.status;
      if (st === 'idle' || st === 'done') return true;
      const s = screen(pane);
      if (!/Yes, I trust this folder/.test(s)) return false;
      mutate(c.rec, pane, ['pane', 'send-keys', pane, /❯\s*(?:\d+\.\s*)?Yes, I trust/.test(s) ? 'enter' : 'down']);
      return false;
    },
    ms,
    1000,
  );
  if (r.timeout) throw env('no trust prompt or agent not started');
}

export async function setup(c: Ctx, needs: Set<string>): Promise<void> {
  let account = '';
  const fake = c.preview?.fakeClaude ?? null;
  if (needs.has('claude') || needs.has('hl2')) {
    account = pinnedAccount();
    // preview start gave the orchestrators that account as env (its record has the Desks it wrote); one from before the .envrc has none
    if (c.preview?.orch !== orchConfig(account, fake, !!c.preview?.herdr))
      throw env(
        `the preview's orchestrators are not pinned to ${accountName(account)} (restart it with preview start)`,
      );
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
    try {
      guard(c.rec, id);
    } catch {
      throw env(`wc- label not found for ${id}`);
    }
  }
  // and the guard refuses a real tab even when it is recorded (read-only: nothing is mutated)
  const real = herdr(['tab', 'list']).tabs.find(
    (t: any) =>
      !String(t.label).startsWith('wc-') &&
      t.workspace_id !== ws &&
      !String(herdr(['workspace', 'get', t.workspace_id]).workspace.label).startsWith('wc-'),
  );
  if (real) {
    let refused = false;
    try {
      guard({ ...c.rec, tabs: [real.tab_id] }, real.tab_id);
    } catch {
      refused = true;
    }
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
    const st = await waitFn(
      async () => {
        const a = (await paneOf(c, less))?.agent;
        return a?.name === 'claude' && a.status === 'idle';
      },
      10_000,
      300,
    );
    if (st.timeout) throw env('report-agent not reflected');
    const rd = await waitFn(
      async () =>
        (await api(c, 'GET', `/api/panes/${enc(less)}/read?source=visible&lines=200&format=ansi`)).appScroll === true,
      10_000,
      300,
    );
    if (rd.timeout) throw env('no appScroll pane');
  }
  if (probe) {
    // a process in its foreground first, as wc-less's less: an agent pane whose shell is in the foreground has no known
    // account (the bridge's paneAccount), so no Desk would list it
    mutate(c.rec, probe, ['pane', 'run', probe, 'cat']);
    const fg = await waitFn(
      () => {
        const pi = herdr(['pane', 'process-info', '--pane', probe]).process_info;
        return !!pi?.foreground_process_group_id && pi.foreground_process_group_id !== pi.shell_pid;
      },
      10_000,
      200,
    );
    if (fg.timeout) throw env('wc-probe: cat not in the foreground');
    c.rec.reported.push(probe);
    save(c.rec);
    mutate(c.rec, probe, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', 'idle', probe]);
  }
  if (shell && (await waitFn(() => /^wc-A$/m.test(screen(shell)), 15_000, 300)).timeout)
    throw env('wc-shell output missing');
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

/** Reports wc-less's status and waits for /api/state to show it (the agent_status push goes out with it).
 *  idle after a turn shows as done until herdr counts it seen. */
export async function reportLess(c: Ctx, state: string): Promise<void> {
  const less = c.rec.names.less;
  const want = state === 'idle' ? ['idle', 'done'] : [state];
  mutate(c.rec, less, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', state, less]);
  if ((await waitFn(async () => want.includes((await paneOf(c, less))?.agent?.status), 5000, 100)).timeout)
    throw env(`wc-less not ${state}`);
}
