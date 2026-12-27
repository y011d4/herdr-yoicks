/**
 * `node tools/e2e/main.ts shots`, the PR screenshots, needs no herdr and no bridge: it serves tools/shots-fixture/'s made-up data and a web build for the shots
 * (DIR = a `pnpm exec vite build --mode shots` web/dist), and shoots, before and after: each full screen (the fixture's
 * scenes.ts, but an `extra` one: only when --only names it) on a phone and a PC (or the sizes it names), <scene>-<phone|pc>.<side>.png, and
 * each component drawn alone at its sizes (web/src/shots/index.tsx: #/shot/<name>, whose list the after side's #/shot gives; a build without it, from before them,
 * gets a 1x1 PNG for each), <name>-<size>.<side>.png: its box with any dropdown it opened. It writes for each changed
 * one <name>.diff.png (where its pixels differ), and manifest.json (screen, or part: a component; which changed: the
 * PNGs' bytes differ; how many pixels) into --out. A component's shot has nothing of the app's layout in it, so a
 * change to that layout changes the full screens alone. Each shot gets a browser context of its own (the app keeps seen-done, the last Desk, drafts in localStorage), a frozen clock (the fixture's T0 + 30s), UTC,
 * en-US, no animations (CSS transitions off: Mantine's JS-timed ones then show their end state two frames in), its
 * images decoded, and Chrome's software raster drawing every frame whole (no GPU, no partial raster: on CI's
 * emulated GPU the anti-aliased rim of an overlay, the chat's ↓ over a card, once came out a step off in 18 pixels,
 * main's side only, which failed an approval), and glyphs at whole pixels (no subpixel positioning: at 2x, the check
 * editor's monospace text, in a scroller of its own, now and then came out half a pixel lower: 8,972 px of it
 * on CI), so the same build shoots the same bytes. CJK text is drawn from one
 * font the tool fetches (fonts.ts's CJK_FONT: the runners have none), and the shots stop where Japanese would be boxes. CI
 * (.github/workflows/screenshots.yml, then screenshots-publish.yml) posts the changed ones on the PR and keeps its
 * `screenshots` status pending until the user approves the changed components with the box in its comment (the full
 * screens are shown, outside the approval).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { type Cdp, connectCdp, PC_MOUSE, startChrome } from './cdp.ts';
import { CJK, cjkDrawn, fontsConf } from './fonts.ts';
import { env, js, sleep, waitFn } from './util.ts';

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
  // the narrowest phone, for the components that ask for it (shots/index.tsx's sizes); its name ends as a phone's: the viewer
  // shows those at 2x
  { id: 'narrow-phone', metrics: { width: 320, height: 640, deviceScaleFactor: 2, mobile: true } },
];

/** A bridge's stand-in over the fixture, loopback only: its reads, a /ws that sends the State once, and the web build
 *  use() last chose (but sw.js: a service worker would only add a step). Writes answer ok and change nothing (a Desk's
 *  ■ also gives the fixture's `restore` back): a component that needs another State makes it (web/src/shots/index.tsx). One
 *  server for both builds, on SHOTS_PORT in every run: the origin shows on screen (Settings' Bridge URL). `renamed`: the
 *  entry under a fixed name, which needs a --mode shots build: another's chunks import it by its own, a second app. */
export async function fixtureServer(
  renamed = true,
): Promise<{ url: string; use: (dist: string) => void; close: () => void }> {
  const [{ state, config, rules }, { screen }, { questions }, { transcripts, restore }, { activity }, { pages }] =
    await Promise.all([
      import('../shots-fixture/desks.ts'),
      import('../shots-fixture/agents.ts'),
      import('../shots-fixture/questions.ts'),
      import('../shots-fixture/chat.ts'),
      import('../shots-fixture/activity.ts'),
      import('../shots-fixture/pages.ts'),
    ]);
  let root = '';
  let entry = '';
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.json': 'application/json',
    '.webmanifest': 'application/manifest+json',
    '.ico': 'image/x-icon',
  };
  const send = (res: http.ServerResponse, status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(body);
  };
  const json = (res: http.ServerResponse, body: unknown) => send(res, 200, 'application/json', js(body));
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const p = u.pathname;
    // the pane or Desk a route names, or null for another route
    const id = (re: RegExp): string | null => {
      const m = p.match(re);
      return m && decodeURIComponent(m[1]);
    };
    if (p === '/api/state') return json(res, state);
    const read = id(/^\/api\/panes\/([^/]+)\/read$/);
    if (read !== null) {
      const ansi = screen(read);
      return json(res, { ansi, text: ansi.replace(/\u001b\[[0-9;]*m/g, ''), appScroll: false });
    }
    const asked = id(/^\/api\/panes\/([^/]+)\/question$/);
    if (asked !== null) return json(res, questions[asked] ?? { id: '' }); // none: its screen's
    const told = id(/^\/api\/panes\/([^/]+)\/transcript$/);
    if (told !== null) {
      const items = transcripts[told];
      return json(
        res,
        !items
          ? { available: false }
          : u.searchParams.has('after')
            ? { available: true, sessionId: 's1', items: [], cursor: 1 }
            : { available: true, sessionId: 's1', items, cursor: 1, reset: true },
      );
    }
    if (/^\/api\/orchestrators\/[^/]+\/rules$/.test(p) && req.method === 'GET') return json(res, rules);
    const desk = id(/^\/api\/orchestrators\/([^/]+)\/activity$/);
    if (desk !== null && req.method === 'GET') return json(res, activity[desk] ?? { events: [], more: false });
    const shelf = id(/^\/api\/orchestrators\/([^/]+)\/pages$/);
    if (shelf !== null) return json(res, { pages: pages[shelf] ?? [] });
    if (/^\/api\/orchestrators\/[^/]+\/interrupt$/.test(p)) return json(res, { ok: true, restore }); // ■: the message just sent, back
    if (p === '/api/config' && req.method === 'GET') return json(res, config);
    if (p.startsWith('/api/'))
      return req.method === 'GET'
        ? send(res, 404, 'application/json', js({ error: { code: 'not_found', message: p } }))
        : json(res, { ok: true });
    // the entry script under a fixed name: the app shows its file's hash (BUILD), which any code change changes
    if (p === '/' || p === '/index.html') {
      const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
      entry = html.match(/\/assets\/[\w-]+-[\w-]{8}\.js/)?.[0] ?? '';
      return send(res, 200, 'text/html', entry && renamed ? html.replace(entry, '/assets/index-shots000.js') : html);
    }
    const file = path.join(root, p === '/assets/index-shots000.js' ? entry : p);
    if (p === '/sw.js' || !file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile())
      return send(res, 404, 'text/plain', 'not found');
    send(res, 200, types[path.extname(file)] ?? 'application/octet-stream', fs.readFileSync(file));
  });
  server.on('upgrade', (req, sock) => {
    // the handshake, then the State once; what the page sends is read and dropped
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    // the subprotocol the app offers (its token rides beside it) named back, as the bridge does, or the browser drops the socket
    const proto = String(req.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .some((p) => p.trim() === 'yoicks')
      ? 'Sec-WebSocket-Protocol: yoicks\r\n'
      : '';
    sock.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${proto}\r\n`,
    );
    const body = Buffer.from(js({ type: 'state', state }));
    const n = body.length;
    const head =
      n < 126
        ? [0x81, n]
        : n < 65536
          ? [0x81, 126, n >> 8, n & 255]
          : [0x81, 127, 0, 0, 0, 0, n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
    sock.write(Buffer.concat([Buffer.from(head), body]));
    sock.on('data', () => {});
    sock.on('error', () => {});
  });
  // a fixed port: the origin is on screen, and the gate compares a screen's bytes across runs (the digest the
  // comment shows against the one the label's run gets), so a port of the run's own would change them
  await new Promise<void>((r, j) => {
    server.once('error', j);
    server.listen(SHOTS_PORT, '127.0.0.1', r);
  }).catch((e) => {
    throw env(`shots: 127.0.0.1:${SHOTS_PORT}: ${e.code ?? e} (another shots run?)`);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    use: (dist) => {
      root = path.resolve(dist);
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** Each component's own PNG where a build doesn't draw it (one from before shots/index.tsx, or from before the component
 *  came): a 1x1 one, which the diff shows against the other side's. */
const NO_SHOT = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/** In a component's page (web/src/shots/index.tsx): its box ([data-shot-clip], scrolled into view) with whatever it opened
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

/** A page's clock, frozen at `t` as it loads, that still moves with the page's own time (timers run). */
export const clock = (t: number) => `{ const T = ${t}, p0 = performance.now(), R = Date;
  class D extends R { constructor(...a) { super(...(a.length ? a : [T + performance.now() - p0])); } static now() { return T + performance.now() - p0; } }
  globalThis.Date = D; }`;

/** `shots --serve DIR`: the stand-in over a build of DIR, for a look by hand (the components' catalog at #/shot), until Ctrl+C. */
async function serveShots(dist: string): Promise<number> {
  if (!fs.existsSync(path.join(dist, 'index.html')))
    throw env(`no index.html in ${dist} (pnpm exec vite build --mode shots)`);
  const server = await fixtureServer();
  server.use(dist);
  console.log(
    `the fixture over ${dist}: ${server.url}/?token=shots#/shot (the components; #/desk/personal… the app). Ctrl+C stops it`,
  );
  await new Promise<void>((r) => process.once('SIGINT', () => r()));
  server.close();
  return 0;
}

export async function shots(o: Record<string, any>): Promise<number> {
  if (o.serve) return serveShots(o.serve);
  if (!o.after || !o.out)
    throw new Error('shots needs --after DIR and --out DIR (and --before DIR to compare), or --serve DIR');
  const [{ T0 }, { scenes }] = await Promise.all([
    import('../shots-fixture/time.ts'),
    import('../shots-fixture/scenes.ts'),
  ]);
  const only = o.only ? new Set(String(o.only).split(',')) : null;
  // the frozen clock, and nothing animated
  const init = `${clock(T0 + 30_000)}
    document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style');
      s.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}';
      document.head.append(s); });`;
  const out = path.resolve(o.out);
  fs.mkdirSync(out, { recursive: true });
  const sides = [
    ['before', o.before],
    ['after', o.after],
  ].filter(([, d]) => d) as Array<[string, string]>;
  for (const [, d] of sides)
    if (!fs.existsSync(path.join(d, 'index.html')))
      throw env(`no index.html in ${d} (pnpm exec vite build --mode shots)`);
  const fonts = await fontsConf();
  const server = await fixtureServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoicks-shots-'));
  const chrome = startChrome(
    dir,
    ['--hide-scrollbars', '--disable-gpu', '--disable-partial-raster', '--disable-font-subpixel-positioning', PC_MOUSE],
    fonts,
  );
  const proc = chrome.proc;
  let cdp: Cdp | null = null;
  try {
    cdp = await connectCdp(await chrome.url);
    const c = cdp;
    type Ev = (expression: string) => Promise<any>;
    type Send = (method: string, params?: object) => Promise<any>;
    /** `hash` of the build in use (server.use) at `size`, in a browser context of its own (the app keeps seen-done, the
     *  last Desk, drafts in localStorage); `then` reads the page before the context goes. */
    const page = async <T>(
      size: (typeof SIZES)[number],
      hash: string,
      then: (S: Send, ev: Ev) => Promise<T>,
    ): Promise<T> => {
      const { browserContextId } = await c.send('Target.createBrowserContext');
      try {
        const { targetId } = await c.send('Target.createTarget', { url: 'about:blank', browserContextId });
        const { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
        const S: Send = (method, params = {}) => c.send(method, params, sessionId);
        const ev: Ev = async (expression) =>
          (await S('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
        await S('Page.enable');
        await S('Page.addScriptToEvaluateOnNewDocument', { source: init });
        await S('Emulation.setTimezoneOverride', { timezoneId: 'UTC' });
        await S('Emulation.setLocaleOverride', { locale: 'en-US' });
        await S('Emulation.setDeviceMetricsOverride', size.metrics);
        await S(
          'Emulation.setTouchEmulationEnabled',
          size.metrics.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false },
        );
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
      const cjk =
        String(
          await ev(
            "document.body.innerText + [...document.querySelectorAll('textarea, input')].map((e) => ' ' + e.value + ' ' + e.placeholder).join('')",
          ),
        )
          .match(CJK)
          ?.join('') ?? '';
      const drawn = cjk ? await ev(cjkDrawn(cjk)) : 'ok';
      if (drawn !== 'ok')
        throw env(
          `shots: ${name}: ${drawn}: it would be shot as boxes${fonts ? ` (fontconfig: ${fonts})` : ' (no CJK font: see CJK_FONT)'}`,
        );
    };
    const capture = async (S: Send, clip?: object): Promise<Buffer> =>
      Buffer.from((await S('Page.captureScreenshot', { format: 'png', ...(clip && { clip }) })).data, 'base64');
    /** A full screen: the app on `scene`'s route, once its `ready` holds (10 s at most). */
    const screen = (scene: (typeof scenes)[number], size: (typeof SIZES)[number]) =>
      page(size, scene.hash, async (S, ev) => {
        const ready = !(
          await waitFn(() => ev(`(() => { try { return !!(${scene.ready}); } catch { return false; } })()`), 10_000)
        ).timeout;
        await settle(ev, `${scene.name}-${size.id}`);
        return { png: await capture(S), ready };
      });
    /** A component alone (web/src/shots/index.tsx's #/shot/<name>), once its page says it is drawn (10 s at most). */
    const component = (name: string, size: (typeof SIZES)[number]) =>
      page(size, `#/shot/${name}`, async (S, ev) => {
        const ready = (await waitFn(() => ev('document.body.dataset.shot'), 10_000)).v === 'ready';
        if (ready) await settle(ev, `${name}-${size.id}`);
        const box = ready ? await ev(BOX_JS) : null;
        return box ? { png: await capture(S, box), ready: true } : { png: NO_SHOT, ready: false };
      });
    // the components each build draws alone (shots/index.tsx's list, at #/shot); none in a build from before them
    type Listed = Array<{ name: string; sizes: string[] }>;
    const listed: Record<string, Listed | null> = {};
    for (const [side, d] of sides) {
      server.use(d);
      listed[side] = await page(SIZES[0], '#/shot', async (_S, ev) =>
        (await waitFn(() => ev("document.body.dataset.shot === 'index'"), 10_000)).timeout
          ? null
          : ev('window.shotList'),
      );
    }
    if (!listed.after)
      throw env(`${o.after} draws no components alone: build it with \`pnpm exec vite build --mode shots\``);
    // what is shot: each full screen on a phone and a PC (or at its own sizes), each component at its sizes (the after side's list)
    const jobs = [
      ...scenes
        .filter((s) => (only ? only.has(s.name) : !s.extra))
        .flatMap((scene) =>
          SIZES.filter((z) => (scene.sizes ?? ['phone', 'pc']).includes(z.id)).map((size) => ({
            name: `${scene.name}-${size.id}`,
            kind: 'screen' as const,
            size,
            shoot: () => screen(scene, size),
          })),
        ),
      ...listed.after
        .filter((s) => !only || only.has(s.name))
        .flatMap((s) =>
          SIZES.filter((z) => s.sizes.includes(z.id)).map((size) => ({
            name: `${s.name}-${size.id}`,
            kind: 'part' as const,
            size,
            has: (side: string) => !!listed[side]?.some((x) => x.name === s.name),
            shoot: () => component(s.name, size),
          })),
        ),
    ];
    const names = jobs.map((j) => j.name);
    // a scene's size no SIZES has would drop it from the shots unsaid
    const size = scenes.flatMap((s) => s.sizes ?? []).find((id) => !SIZES.some((z) => z.id === id));
    if (size) throw new Error(`shots: no size ${size} (tools/shots-fixture/scenes.ts, shots.ts's SIZES)`);
    const bad = names.find((n, i) => !/^[a-z0-9-]{1,64}$/.test(n) || names.indexOf(n) !== i);
    if (bad)
      throw new Error(
        `shots: ${bad} is twice or not [a-z0-9-] (tools/shots-fixture/scenes.ts, web/src/shots/index.tsx)`,
      );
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
    if (probe.pixels !== 1 || probe.near !== '255,0,255' || probe.far === '255,0,255')
      throw new Error(`the diff is broken: ${js(probe)}`);
    const manifest: Array<{
      name: string;
      kind: 'screen' | 'part';
      changed: boolean | null;
      notReady: string[];
      pixels: number | null;
    }> = [];
    for (const job of jobs) {
      // both sides shoot the same name, from the same fixture
      const got: Record<string, Buffer> = {};
      const notReady: string[] = [];
      // a side whose build doesn't list the component is NO_SHOT at once: one the PR adds (main's list, read, lacks it) is
      // new, not "not ready"; without main's list (it didn't load) the side stays not ready
      const added = 'has' in job && !!listed.before && !job.has('before');
      for (const [side, d] of sides) {
        server.use(d);
        const r = 'has' in job && !job.has(side) ? { png: NO_SHOT, ready: added } : await job.shoot();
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
      console.log(
        `${changed === null ? 'shot   ' : changed ? 'CHANGED' : 'same   '} ${job.name}${changed ? ` (${pixels} px)` : ''}${added ? ' (new)' : ''}${notReady.length ? ` (not ready: ${notReady.join(', ')})` : ''}`,
      );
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
