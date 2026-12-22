import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_ROOT = path.join(os.homedir(), '.local/state/herdr-yoicks-e2e');
export const E2E_ROOT = process.env.E2E_ROOT || DEFAULT_ROOT;
export const WORK = path.join(E2E_ROOT, 'work');
// A private herdr (`herdr start`): while $E2E_ROOT/herdr exists, everything this root runs (its herdr calls, the preview
// bridge) goes to that server's socket and never to the desktop's; a stopped one fails closed, never falls back.
export const PRIV = path.join(E2E_ROOT, 'herdr');
export const PRIV_SOCK = path.join(PRIV, '.config', 'herdr', 'herdr.sock'); // where herdr puts it under its own HOME
/** The env for a herdr CLI call to the private server: none of the desktop herdr's pane variables. */
export const privCliEnv = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('HERDR_'))),
  HERDR_SOCKET_PATH: PRIV_SOCK,
});
export const PRIV_AT_START = fs.existsSync(PRIV);
if (PRIV_AT_START) {
  for (const k of Object.keys(process.env)) if (k.startsWith('HERDR_')) delete process.env[k];
  process.env.HERDR_SOCKET_PATH = PRIV_SOCK;
}
export const PROD_PORT = '8390';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const enc = encodeURIComponent;
export const js = JSON.stringify;
export class EnvError extends Error {}
export const env = (msg: string) => new EnvError(msg);

export async function waitFn<T>(
  fn: () => T | Promise<T>,
  ms: number,
  step = 100,
): Promise<{ v: T; ms: number; timeout: boolean }> {
  const t0 = Date.now();
  for (;;) {
    const v = await Promise.resolve()
      .then(fn)
      .catch(() => undefined as T);
    if (v) return { v, ms: Date.now() - t0, timeout: false };
    if (Date.now() - t0 >= ms) return { v, ms: Date.now() - t0, timeout: true };
    await sleep(step);
  }
}
export const previewDir = (port: string) => path.join(E2E_ROOT, `preview-${port}`);
export const ms = (r: { ms: number; timeout: boolean }) => (r.timeout ? 'timeout' : `${r.ms}ms`);
