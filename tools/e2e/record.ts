/**
 * `node tools/e2e/main.ts record SCRIPT.ts --out PAGE.html [--after DIR]`: a script's steps (CLAUDE.md has one) in the web
 * UI (DIR, its build: web/dist by default), over the PR screenshots' made-up data, as a video in an HTML page for the user's
 * phone. It needs ffmpeg. Each step's caption is drawn over the page as it happens, and listed under the video.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connectCdp, Page, PC_MOUSE, startChrome } from './cdp.ts';
import { CJK, fontsConf } from './fonts.ts';
import { clock, fixtureServer } from './shots.ts';
import { env, js, sleep } from './util.ts';

export interface Recording {
  title: string;
  about: string;
  pc?: boolean; // a PC's mouse and keys, in a window as narrow as a phone; else a phone's touch
  /** From the Desk personal's chat. `ms`: how long a step stays. The same caption again is one step, its keys side by side. */
  run: (m: {
    key: (key: string, caption: string, ms?: number) => Promise<void>;
    tap: (selector: string, caption: string, ms?: number) => Promise<void>; // a click with `pc`
    type: (text: string, caption: string, ms?: number) => Promise<void>; // where the focus is
    say: (caption: string, ms?: number) => Promise<void>;
    until: (expression: string) => Promise<void>; // fails unless it holds within 10 s: no video of what didn't happen
    pg: Page; // its ev, S, drag…, for the rest
  }) => Promise<void>;
}

const SIZE = { width: 390, height: 700 };
const KEYS: Record<string, number> = { Escape: 27, Enter: 13, Tab: 9, ArrowUp: 38, ArrowDown: 40 };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** In the page: recCap(keys, text, title) draws a caption (the title's dims the page), recTap(x, y) a finger's ring. */
const DRAW = `globalThis.recCap = (keys, text, title) => {
  const d = document.getElementById('rec-cap') ?? document.documentElement.appendChild(Object.assign(document.createElement('div'), { id: 'rec-cap' }));
  d.style.cssText = 'position:fixed;left:50%;top:var(--rec-top,228px);transform:translateX(-50%);z-index:2147483647;pointer-events:none;display:flex;align-items:center;gap:10px;box-sizing:border-box;width:max-content;max-width:366px;padding:10px 16px;border-radius:14px;background:#fff;color:#111;font:600 ' + (title ? 20 : 16) + 'px/1.35 system-ui,sans-serif;box-shadow:' + (title ? '0 0 0 100vmax #000b' : '0 6px 24px #000a');
  d.replaceChildren(...keys.map((k) => { const b = document.createElement('kbd'); b.textContent = k;
    b.style.cssText = 'padding:6px 12px;border:2px solid #111;border-bottom-width:5px;border-radius:9px;background:#ffd84d;font:700 22px/1 system-ui,sans-serif'; return b; }), text);
  d.querySelector('kbd:last-of-type')?.animate([{ transform: 'translateY(4px) scale(.9)' }, {}], 350);
};
globalThis.recTap = (x, y) => { const d = document.documentElement.appendChild(document.createElement('div'));
  d.style.cssText = 'position:fixed;left:' + (x - 24) + 'px;top:' + (y - 24) + 'px;width:48px;height:48px;z-index:2147483647;pointer-events:none;border-radius:50%;background:#ffd84d99;box-shadow:0 0 0 2px #fff';
  d.animate([{ transform: 'scale(1.5)', opacity: 0 }, { opacity: 1, offset: 0.4 }, { opacity: 0 }], 700).finished.then(() => d.remove()); };`;

const page = (r: Recording, steps: string, video: string, poster: string) => `<!doctype html>
<html lang="${r.about.match(CJK) ? 'ja' : 'en'}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(r.title)}</title>
<style>
:root { color-scheme: light dark }
body { max-width: 480px; margin: 0 auto; padding: 16px; background: light-dark(#fff, #111318); color: light-dark(#1c1f26, #e2e4ea); font: 16px/1.6 system-ui, sans-serif; overflow-wrap: anywhere }
video { width: 100%; height: auto; border-radius: 12px }
h1 { margin: 0; font-size: 20px }
kbd { padding: 1px 8px; border: 1px solid #8e93aa; border-bottom-width: 3px; border-radius: 6px; font: 600 14px system-ui, sans-serif }
</style>
<h1>${esc(r.title)}</h1>
<p>${esc(r.about)}</p>
<video controls muted playsinline width="${SIZE.width}" height="${SIZE.height}" poster="data:image/jpeg;base64,${poster}" src="data:video/mp4;base64,${video}"></video>
<ol>${steps}</ol>
`;

export async function record(script: string | undefined, o: Record<string, any>): Promise<number> {
  const dist = o.after ?? 'web/dist';
  if (!script || !o.out) throw new Error('usage: record SCRIPT.ts --out PAGE.html [--after DIR]');
  if (!fs.existsSync(path.join(dist, 'index.html'))) throw env(`no index.html in ${dist} (pnpm run build:web)`);
  const r: Recording = (await import(path.resolve(script))).default;
  const { T0 } = await import('../shots-fixture/time.ts'); // by the real clock its data's minutes ago are months
  const home = (await import('../shots-fixture/scenes.ts')).scenes.find((s) => s.name === 'screen-home')!;
  const server = await fixtureServer(false);
  server.use(dist);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoicks-record-')); // Chrome's profile too: no draft of the last run's
  // the scale is Chrome's own: the screencast leaves out an emulated one, and a screenshot halves a tap's x and y meanwhile
  const args = ['--hide-scrollbars', '--force-device-scale-factor=2', ...(r.pc ? [PC_MOUSE] : [])];
  const chrome = startChrome(path.join(dir, 'chrome'), args, await fontsConf());
  try {
    const pg = new Page(null as any); // no run of checks: only what drives a page
    pg.cdp = await connectCdp(await chrome.url);
    ({ targetId: pg.targetId } = await pg.cdp.send('Target.createTarget', { url: 'about:blank' }));
    ({ sessionId: pg.sid } = await pg.cdp.send('Target.attachToTarget', { targetId: pg.targetId, flatten: true }));
    const until = async (expression: string) => {
      if ((await pg.until(expression, 10_000)).timeout) throw new Error(`never: ${expression}`);
    };
    const steps: Array<{ keys: string[]; text: string }> = [];
    const step = async (text: string, ms: number, key = '', act?: () => Promise<unknown>) => {
      if (steps.at(-1)?.text !== text) steps.push({ keys: [], text });
      const { keys } = steps.at(-1)!;
      if (key) keys.push(key.replace('Escape', 'Esc'));
      await pg.ev(`recCap(${js(keys)}, ${js(text)})`);
      await act?.();
      await sleep(ms);
    };
    await pg.S('Page.enable');
    await pg.S('Page.addScriptToEvaluateOnNewDocument', { source: clock(T0 + 30_000) + DRAW });
    await pg.S('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 0, mobile: !r.pc });
    await pg.S('Emulation.setTouchEmulationEnabled', { enabled: !r.pc });
    await pg.S('Page.navigate', { url: `${server.url}/?token=shots${home.hash}` });
    await until(home.ready);
    await pg.ev(`document.fonts.ready.then(() => recCap([], ${js(r.title)}, true))`);
    const moves: Parameters<Recording['run']>[0] = {
      key: (key, caption, ms = 1800) =>
        step(caption, ms, key, async () => {
          const text = key.length === 1 ? key : undefined;
          const e = { key, text, windowsVirtualKeyCode: text?.toUpperCase().charCodeAt(0) ?? KEYS[key] };
          for (const type of ['keyDown', 'keyUp']) await pg.S('Input.dispatchKeyEvent', { type, ...e });
        }),
      tap: (selector, caption, ms = 1800) =>
        step(caption, ms, '', async () => {
          const { x, y } = await pg.at(`document.querySelector(${js(selector)})`);
          await pg.ev(`recTap(${x}, ${y})`);
          await sleep(300); // the ring seen first
          await (r.pc ? pg.S('Input.synthesizeTapGesture', { x, y, gestureSourceType: 'mouse' }) : pg.tap(x, y));
        }),
      type: (text, caption, ms = 1300) =>
        step(caption, ms, '', async () => {
          for (const ch of text) await pg.S('Input.insertText', { text: ch }).then(() => sleep(120));
        }),
      say: (caption, ms = 1800) => step(caption, ms),
      ...{ until, pg },
    };
    const at: number[] = []; // when each picture was drawn (s)
    pg.cdp.on(({ method, params: f }) => {
      if (method !== 'Page.screencastFrame') return;
      fs.writeFileSync(path.join(dir, `${at.push(f.metadata.timestamp) - 1}.jpg`), f.data, 'base64');
      void pg.S('Page.screencastFrameAck', { sessionId: f.sessionId });
    });
    await sleep(1000); // the page settled, the title drawn: else the first picture is an older one
    await pg.S('Page.startScreencast', { format: 'jpeg', quality: 95 });
    await sleep(500); // the title
    await r.run(moves);
    await pg.S('Page.stopScreencast');
    at.push(Date.now() / 1000);
    const list = at.map((t, i) => `file ${Math.min(i, at.length - 2)}.jpg\nduration ${(at[i + 1] ?? t) - t}\n`);
    fs.writeFileSync(path.join(dir, 'list'), list.join(''));
    // what any phone plays (H.264, yuv420p, the usual colors), its first and last pictures a second longer
    const ffmpeg = `-loglevel error -f concat -i list -vf fps=30,tpad=start_mode=clone:start_duration=1:stop_mode=clone:stop_duration=1,scale=out_range=tv:out_color_matrix=bt709,format=yuv420p -c:v libx264 -crf 20 -colorspace bt709 -color_primaries bt709 -color_trc bt709 -movflags +faststart out.mp4`;
    execFileSync('ffmpeg', ffmpeg.split(' '), { cwd: dir });
    const items = steps.map((s) => `<li>${s.keys.map((k) => `<kbd>${esc(k)}</kbd> `).join('')}${esc(s.text)}</li>`);
    const [video, poster] = ['out.mp4', '0.jpg'].map((f) => fs.readFileSync(path.join(dir, f), 'base64'));
    fs.writeFileSync(o.out, page(r, items.join('\n'), video, poster));
    console.log(`${path.resolve(o.out)}: ${fs.statSync(o.out).size} bytes`);
    return 0;
  } finally {
    chrome.proc.kill('SIGKILL');
    server.close();
    await sleep(300);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
