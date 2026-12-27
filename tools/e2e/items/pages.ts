import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { mobile, Page } from '../cdp.ts';
import { type Ctx, result } from '../fixtures.ts';
import { deskDir } from '../preview.ts';
import { js, sleep, waitFn } from '../util.ts';

const DESK = 'wc-o2';

/** Ways out of a page for its script, one of each kind, each to a port of its own; leave() opens a window, then takes the page itself away. */
const TCP = ['fetch', 'preconnect', 'worklet', 'popup', 'navigation'];
const UDP = ['webrtc', 'srcdoc'];
const ways = (at: Record<string, number>) => `const url = (way) => 'http://127.0.0.1:' + ${js(at)}[way] + '/';
const rtc = (port) => {
  const c = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:' + port }] });
  c.createDataChannel('');
  c.setLocalDescription();
};
fetch(url('fetch'), { mode: 'no-cors' }).catch(() => {});
document.head.append(Object.assign(document.createElement('link'), { rel: 'preconnect', href: url('preconnect') }));
new OfflineAudioContext(1, 1, 44100).audioWorklet.addModule(url('worklet')).catch(() => {});
rtc(${at.webrtc});
document.body.append(Object.assign(document.createElement('iframe'), { srcdoc: '<script>(' + rtc + ')(${at.srcdoc})</' + 'script>' }));
const leave = () => { open(url('popup')); location = url('navigation'); };`;

/** What it reaches of the app: the token's storage, the API, another page, and the deletion of that one: by the API, and by
 *  the list's form, asked both ways. */
const reach = (
  desk: string,
  other: string,
) => `const got = { token: 0, api: 0, page: 0, remove: 0, delete: 0 }, gone = new URLSearchParams({ id: '${other}', sure: 1 });
try { got.token = localStorage.length; } catch (e) { got.token = e.name; }
for (const [what, to, o] of [['api', '/api/state'], ['page', '/page/${other}'],
  ['remove', '/api/orchestrators/${desk}/pages/${other}', { method: 'DELETE', mode: 'cors' }], ['delete', '/page/', { method: 'POST', body: gone }]])
  fetch(to, { mode: 'no-cors', ...o }).then(() => { got[what] = 'answered'; }, (e) => { got[what] = e.name; });
const f = Object.assign(document.createElement('form'), { method: 'post', action: '/page/' });
for (const [name, value] of gone) f.append(Object.assign(document.createElement('input'), { name, value }));
document.body.append(f);
f.submit();`;
const REACHED = js({
  token: 'SecurityError',
  api: 'TypeError',
  page: 'TypeError',
  remove: 'TypeError',
  delete: 'TypeError',
});

/**
 * An HTML page's script runs, and takes nothing out: the headers that hold it say nothing when they are wrong, or when
 * Chrome no longer heeds them, so this looks at what arrives. First the same script with nothing to hold it, which must
 * arrive everywhere: else the rest shows nothing.
 */
export async function g1(c: Ctx) {
  const servers: Array<{ close: () => void }> = [];
  // the outside: a connection or a packet is enough, as a name in its address would have told. Each page its own (WebRTC
  // sends again for seconds, its page gone or not)
  const outside = async (tcp: string[], udp: string[], html = () => 'outside') => {
    const hits = new Set<string>();
    const asked = new Set<string>(); // the requests' paths
    const at: Record<string, number> = {};
    for (const way of tcp) {
      const s = http.createServer((q, r) => {
        asked.add(`${way} ${q.url}`);
        r.setHeader('content-type', 'text/html').end(html());
      });
      s.on('connection', () => hits.add(way));
      await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
      at[way] = (s.address() as AddressInfo).port;
      servers.push({
        close: () => {
          s.close();
          s.closeAllConnections();
        },
      });
    }
    for (const way of udp) {
      const s = dgram.createSocket('udp4').on('message', () => hits.add(way));
      await new Promise<void>((ok) => s.bind(0, '127.0.0.1', ok));
      at[way] = s.address().port;
      servers.push(s);
    }
    return { hits, asked, at, out: () => [...hits].join('+') || 'none' };
  };
  const [scripted, plain] = ['a', 'b'].map((x) => x.repeat(32));
  const dir = path.join(deskDir(c.port, DESK), 'pages');
  fs.mkdirSync(dir, { recursive: true });
  const put = (id: string, html: string) =>
    fs.writeFileSync(path.join(dir, `${id}.html`), `<!doctype html><title>wc</title><body>${html}`);

  const { cdp } = c.pg;
  const attach = async (targetId: string) => {
    const pg = new Page(c);
    Object.assign(pg, { cdp, targetId });
    ({ sessionId: pg.sid } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));
    await mobile(pg, true);
    return pg;
  };
  const open = async (url: string) => {
    const pg = await attach((await cdp.send('Target.createTarget', { url: 'about:blank' })).targetId);
    await pg.S('Page.navigate', { url });
    await pg.until(`location.href === ${js(url)} && document.readyState === 'complete'`, 10_000);
    return pg;
  };
  const targets = async (): Promise<any[]> => (await cdp.send('Target.getTargets')).targetInfos;
  // as a tap would: a window opens for nothing less
  const leave = (pg: Page) => pg.S('Runtime.evaluate', { expression: 'leave()', userGesture: true });
  // (not tapEl: with a page's scripts off no frame or timer calls back, and it would wait for one)
  const tap = async (pg: Page, el: string) => {
    await pg.S('Page.bringToFront'); // a tab behind another answers no touch
    const p = await pg.ev(
      `(() => { const r = ${el}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`,
    );
    await pg.tap(p[0], p[1]);
  };
  const LINK = `document.querySelector('a')`;
  try {
    const free = await outside(TCP, UDP);
    const host = await outside(['page'], [], () => `<!doctype html><body><script>${ways(free.at)}</script>`);
    const loose = await open(`http://127.0.0.1:${host.at.page}/`);
    const took = await waitFn(() => free.hits.size === TCP.length + UDP.length - 2, 15_000);
    await leave(loose);
    const all = await waitFn(() => free.hits.size === TCP.length + UDP.length, 5000);
    result(c, !all.timeout, 'G1.free', `out=${free.out()}`, 'with nothing to hold the script, it gets out every way');

    const held = await outside([...TCP, 'link'], UDP);
    const direct = await outside(['link'], []);
    const link = (at: Record<string, number>) => `<p><a href="http://127.0.0.1:${at.link}/?q=1">outside</a>`;
    put(scripted, `${link(held.at)}<script>${ways(held.at)}\n${reach(DESK, plain)}</script>`);
    put(plain, link(direct.at));
    const page = `${c.base}/page/${scripted}`;
    const pg = await open(page);
    const got = await pg.until(`got.api && got.page && got.remove && got.delete && JSON.stringify(got)`, 5000);
    await sleep(Math.max(3000, 2 * took.ms)); // longer than the loose one took
    await leave(pg);
    await sleep(Math.max(1500, 2 * all.ms));
    const there = fs.existsSync(path.join(dir, `${plain}.html`));
    result(
      c,
      !held.hits.size && there && got.v === REACHED,
      'G1.held',
      `${(await cdp.send('Browser.getVersion')).product},out=${held.out()},got=${got.v},other_page=${there ? 'there' : 'deleted'}`,
      'its script ran, nothing got out, and neither the token, the API nor another page was reached, nor that one deleted',
    );

    // its link to elsewhere shows where it leads first; one in a page without a script opens at once
    const again = await open(page);
    await tap(again, LINK);
    const asks = await waitFn(async () => (await targets()).find((t) => t.url.includes('/page/open?u=')), 5000);
    const ask = await attach(asks.v?.targetId);
    const shown = await ask.until(`${LINK}?.textContent`, 5000);
    const before = held.out();
    await tap(ask, LINK);
    const opened = await waitFn(() => held.asked.has('link /?q=1'), 5000);
    await tap(again, `document.querySelector('yoicks-back').shadowRoot.querySelector('a[href="/page/"]')`);
    // (asked of Chrome, not of the page: an evaluate sent as it goes from one to the next can stay unanswered)
    const back = await waitFn(
      async () => (await targets()).some((t) => t.targetId === again.targetId && t.title === 'HTML pages'),
      5000,
    );
    await tap(await open(`${c.base}/page/${plain}`), LINK);
    const plainly = await waitFn(() => direct.asked.has('link /?q=1'), 5000);
    result(
      c,
      shown.v === `http://127.0.0.1:${held.at.link}/?q=1` &&
        before === 'none' &&
        !opened.timeout &&
        !back.timeout &&
        !plainly.timeout,
      'G1.link',
      `shown=${shown.v},out_before=${before},opened=${!opened.timeout},back=${!back.timeout},plain=${!plainly.timeout}`,
      'the address shown and nothing sent, then opened by a tap; its ← HTML pages works; a page without a script opens its link at once',
    );
  } finally {
    for (const { targetId, type } of await targets())
      if (type === 'page' && targetId !== c.pg.targetId)
        await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    for (const s of servers) s.close();
    for (const id of [scripted, plain]) fs.rmSync(path.join(dir, `${id}.html`), { force: true });
    await c.pg.S('Page.bringToFront');
  }
}
