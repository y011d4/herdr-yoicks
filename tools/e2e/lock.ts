import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { E2E_ROOT, env, PRIV, PRIV_AT_START } from './util.ts';

export const LOCK = path.join(E2E_ROOT, 'lock');

export async function lock(): Promise<() => void> {
  fs.mkdirSync(E2E_ROOT, { recursive: true });
  const p = spawn('flock', ['-n', '-E', '75', '-o', LOCK, 'sh', '-c', 'echo locked; exec cat >/dev/null'], {
    stdio: ['pipe', 'pipe', 'inherit'],
    detached: true,
  });
  const got = await new Promise<boolean>((res, rej) => {
    p.stdout!.once('data', () => res(true));
    p.once('exit', () => res(false));
    p.once('error', (e) => rej(env(`flock: ${e.message}`)));
  });
  if (!got) throw env('another e2e run');
  if (spawnSync('flock', ['-n', LOCK, 'true']).status === 0) throw env('run without lock');
  // this process chose its herdr (its env) at its start; a herdr start|stop since then would leave it on the other
  if (fs.existsSync(PRIV) !== PRIV_AT_START) {
    p.stdin!.end();
    throw env('the root switched herdr since this command started: run it again');
  }
  return () => p.stdin!.end();
}
