import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from './fixtures.ts';
import { fontsConf } from './fonts.ts';
import { guard, save } from './herdr.ts';
import { env, js, sleep, waitFn } from './util.ts';

export type Cdp = {
  send: (method: string, params?: object, sessionId?: string) => Promise<any>;
  on: (fn: (m: any) => void) => void;
  close: () => void;
};

export async function connectCdp(url: string): Promise<Cdp> {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let n = 0;
  const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void; method: string }>();
  const fns: Array<(m: any) => void> = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    const p = m.id ? pending.get(m.id) : undefined;
    if (p) {
      pending.delete(m.id);
      if (m.error) p.rej(new Error(`${p.method}: ${m.error.message}`));
      else p.res(m.result);
    } else for (const f of fns) f(m);
  };
  return {
    send: (method, params = {}, sessionId) =>
      new Promise((res, rej) => {
        pending.set(++n, { res, rej, method });
        ws.send(js({ id: n, method, params, sessionId }));
      }),
    on: (f) => fns.push(f),
    close: () => ws.close(),
  };
}

export interface Req {
  t: number;
  method: string;
  url: string;
  body: any;
}
interface Frame {
  t: number;
  payload: string;
  msg?: any;
}

export class Page {
  cdp!: Cdp;
  sid = '';
  targetId = '';
  proc!: ReturnType<typeof spawn>;
  reqs: Req[] = [];
  resps: Array<{ t: number; id: string; url: string; status: number; type: string; sw: boolean }> = [];
  wsSent: Frame[] = [];
  wsRecv: Frame[] = [];
  wsCreated: number[] = [];
  wsClosed: number[] = [];
  swFails = 0;
  refused: string[] = [];
  /** GETs whose URL contains `hold` are held unsent in `held` until release(): a bridge that answers late */
  hold: string | null = null;
  held: any[] = [];
  /** GETs answered here, not by the bridge: by a path the URL ends with, its JSON (W4: a question no transcript has) */
  fakes = new Map<string, unknown>();
  /** state frames aren't kept: stateMarkT is when the first one containing stateMark arrived (0: none yet) */
  stateMark = '';
  stateMarkT = 0;
  c: Ctx;
  constructor(c: Ctx) {
    this.c = c;
  }

  S = (method: string, params: object = {}) => this.cdp.send(method, params, this.sid);

  async ev(expr: string): Promise<any> {
    const r = await this.S('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails)
      throw new Error(`eval: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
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
        await this.until(
          `!document.querySelector('[data-desk-drawer]') && history.state?.deskDrawer === undefined`,
          3000,
        );
      }
      await this.ev(`location.hash = ${js(hash)}`);
      await sleep(300);
      if (i === 2 || !(await this.ev(drawer))) return;
    }
  }
  async load(url: string) {
    const loaded = new Promise<void>((res) => (this.onceLoad = res));
    await this.S('Page.navigate', { url });
    await Promise.race([loaded, sleep(10_000)]);
  }
  onceLoad: () => void = () => {};
  /** `at`: the event's own time (ms since the epoch), its timeStamp in the page; else Chrome's when it dispatches it */
  touch = (type: string, pts: Array<[number, number]>, at?: number) =>
    this.S('Input.dispatchTouchEvent', {
      type,
      touchPoints: pts.map(([x, y], id) => ({ x, y, id })),
      ...(at === undefined ? {} : { timestamp: at / 1000 }),
    });
  /** `dx`: px across too, as `dy` (a swipe). `stamped`: each event carries its planned time (stepMs apart, the lift holdMs after the last move), so what the page
   *  measures from their timeStamps (terminal.ts's fling velocity) doesn't hang on how long Chrome takes to deliver each:
   *  CDP waits for the renderer per non-passive touchmove, 12-50ms on an idle machine, hundreds under a CPU's load. */
  async drag(
    x: number,
    y: number,
    dy: number,
    steps: number,
    stepMs: number,
    holdMs = 0,
    stamped = false,
    dx = 0,
  ): Promise<number> {
    const t0 = Date.now();
    const at = (ms: number): number | undefined => (stamped ? t0 + ms : undefined);
    await this.touch('touchStart', [[x, y]], at(0));
    for (let i = 1; i <= steps; i++) {
      await sleep(stepMs);
      await this.touch('touchMove', [[x + (dx * i) / steps, y + (dy * i) / steps]], at(i * stepMs));
    }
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
    await this.touch('touchStart', [
      [x, y - from],
      [x, y + from],
    ]);
    for (let i = 1; i <= 10; i++) {
      const d = from + ((to - from) * i) / 10;
      await sleep(16);
      await this.touch('touchMove', [
        [x, y - d],
        [x, y + d],
      ]);
    }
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
  async tapEl(el: string) {
    const p = await this.at(el);
    await this.tap(p.x, p.y);
    return Date.now();
  }
  /** Waits (10s at most) until a touch at p lands on `el`: a toast over it goes after 4s. */
  uncovered = (el: string, p: { x: number; y: number }) =>
    this.until(
      `(() => { const e = ${el}; return !!e && e.contains(document.elementFromPoint(${p.x}, ${p.y})); })()`,
      10_000,
    );
  /** Stops holding, and sends the held requests on; returns them (Fetch.requestPaused params). */
  async release(): Promise<any[]> {
    this.hold = null;
    const ps = this.held.splice(0);
    for (const p of ps) await this.S('Fetch.continueRequest', { requestId: p.requestId });
    return ps;
  }
  posts = (t: number, suffix: string) =>
    this.reqs.filter((q) => q.t >= t && q.method === 'POST' && q.url.endsWith(suffix));
  /** The page's own API mutations go through the same guard: a UI bug must not reach a real agent. */
  async guardRequest(p: any) {
    if (this.hold && p.request.method === 'GET' && p.request.url.includes(this.hold)) {
      this.held.push(p);
      return;
    }
    const u = new URL(p.request.url);
    const fake = p.request.method === 'GET' ? this.fakes.get(u.pathname) : undefined;
    if (fake !== undefined) {
      await this.S('Fetch.fulfillRequest', {
        requestId: p.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify(fake)).toString('base64'),
      }).catch(() => {});
      return;
    }
    try {
      const id = u.pathname.match(/^\/api\/(?:panes|agents)\/([^/]+)/)?.[1];
      // (the bridge's own restart and config.json are the preview's: the page talks to no other bridge)
      if (
        p.request.method !== 'GET' &&
        u.pathname !== '/api/bridge/restart' &&
        u.pathname !== '/api/config' &&
        !/^\/api\/orchestrators\/(?:wc-h[12]\/(?:start|send|answer|interrupt|clear|stop|reload|rules|activity\/seen|todos\/[0-9a-f]{6})|wc-(?:h1|o2)\/pages\/[0-9a-f]{32})$/.test(
          u.pathname,
        )
      ) {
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

/** Without touch emulation headless has no pointer: this makes it a PC's mouse (hover, fine), from the next document on. */
export const PC_MOUSE =
  '--blink-settings=primaryPointerType=4,primaryHoverType=2,availablePointerTypes=4,availableHoverTypes=2';

/** Headless Chrome on `dir` as its user-data-dir; `url` resolves to the browser's CDP WebSocket once it listens.
 *  `fonts`: its fontconfig file (fontsConf). */
export function startChrome(
  dir: string,
  args: string[],
  fonts?: string,
): { proc: ReturnType<typeof spawn>; url: Promise<string> } {
  fs.rmSync(path.join(dir, 'DevToolsActivePort'), { force: true });
  const t0 = Date.now();
  const proc = spawn(
    'google-chrome-stable',
    [
      '--headless=new',
      '--mute-audio',
      '--remote-debugging-port=0',
      `--user-data-dir=${dir}`,
      ...args,
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'], env: fonts ? { ...process.env, FONTCONFIG_FILE: fonts } : process.env },
  );
  let tail = '';
  proc.stderr!.on('data', (b) => {
    tail = (tail + b).slice(-2000);
  });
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
    const listening = () =>
      proc.exitCode === null &&
      proc.signalCode === null &&
      fs.readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0];
    const port = await Promise.race([waitFn(listening, CHROME_START_MS), gone]);
    if (port.timeout) throw env(`chrome did not start in ${CHROME_START_MS / 1000} s:\n${tail}`);
    console.log(`chrome started in ${Date.now() - t0} ms`);
    return (await (await fetch(`http://127.0.0.1:${port.v}/json/version`)).json()).webSocketDebuggerUrl as string;
  })();
  return { proc, url };
}

export async function openPage(c: Ctx, profile?: string): Promise<Page> {
  const pg = new Page(c);
  const dir = profile ? path.resolve(profile) : path.join(c.rec.dir, 'chrome');
  fs.mkdirSync(dir, { recursive: true });
  // headless Linux swallows touchmoves within ~30px of the touchstart; 3 makes it ~8px, a phone's 8dp
  const chrome = startChrome(dir, ['--touch-slop-distance=3', PC_MOUSE], await fontsConf());
  pg.proc = chrome.proc;
  if (pg.proc.pid) {
    c.rec.chrome = { pid: pg.proc.pid, dir };
    save(c.rec);
  }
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
      try {
        body = JSON.parse(body);
      } catch {
        /* not JSON */
      }
      pg.reqs.push({ t, method: p.request.method, url: p.request.url, body });
    } else if (m.method === 'Network.responseReceived') {
      pg.resps.push({
        t,
        id: p.requestId,
        url: p.response.url,
        status: p.response.status,
        type: p.type,
        sw: !!p.response.fromServiceWorker,
      });
    } else if (m.method === 'Network.webSocketCreated') pg.wsCreated.push(t);
    else if (m.method === 'Network.webSocketClosed') pg.wsClosed.push(t);
    else if (m.method === 'Network.webSocketFrameSent') pg.wsSent.push({ t, payload: p.response.payloadData });
    else if (m.method === 'Network.webSocketFrameReceived') {
      const payload: string = p.response.payloadData;
      if (/^\{"type":"state"/.test(payload)) {
        // big and frequent: only the marked one's time is kept
        if (pg.stateMark && !pg.stateMarkT && payload.includes(pg.stateMark)) pg.stateMarkT = t;
        return;
      }
      let msg: any;
      try {
        msg = JSON.parse(payload);
      } catch {
        return;
      }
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
export async function mobile(pg: Page, on: boolean): Promise<void> {
  await pg.S(
    'Emulation.setDeviceMetricsOverride',
    on
      ? { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }
      : { width: 1280, height: 844, deviceScaleFactor: 1, mobile: false },
  );
  await pg.S('Emulation.setTouchEmulationEnabled', on ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await sleep(300);
}
