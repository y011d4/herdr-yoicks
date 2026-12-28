import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { mobile, Page } from '../cdp.ts';
import { api, type Ctx, result } from '../fixtures.ts';
import { deskDir } from '../preview.ts';
import { BASE, loadApp } from '../probes.ts';
import { env, js, ms, sleep, waitFn } from '../util.ts';
import { compose, hlDesk, hlItemsSince, hlMark, key } from './headless.ts';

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

/** What it reaches of the app: the token's storage, the API, another page, and the deletion of that one. */
const reach = (desk: string, other: string) => `const got = { token: 0, api: 0, page: 0, remove: 0 };
try { got.token = localStorage.length; } catch (e) { got.token = e.name; }
for (const [what, to, o] of [['api', '/api/state'], ['page', '/page/${other}'],
  ['remove', '/api/orchestrators/${desk}/pages/${other}', { method: 'DELETE', mode: 'cors' }]])
  fetch(to, { mode: 'no-cors', ...o }).then(() => { got[what] = 'answered'; }, (e) => { got[what] = e.name; });`;
const REACHED = js({
  token: 'SecurityError',
  api: 'TypeError',
  page: 'TypeError',
  remove: 'TypeError',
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
    fs.writeFileSync(path.join(dir, `${scripted}.000001.html`), '<!doctype html><title>before</title>');
    put(plain, link(direct.at));
    const page = `${c.base}/page/${scripted}`;
    const pg = await open(page);
    const got = await pg.until(`got.api && got.page && got.remove && JSON.stringify(got)`, 5000);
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
    const versions = `document.querySelector('yoicks-versions').shadowRoot`;
    await tap(again, `${versions}.querySelector('summary')`);
    await again.until(`${versions}.querySelector('details').open`, 5000);
    await tap(again, `${versions}.querySelector('a[href$="/1"]')`);
    // (asked of Chrome, not of the page: an evaluate sent as it goes from one to the next can stay unanswered)
    const older = await waitFn(
      async () => (await targets()).some((t) => t.targetId === again.targetId && t.title === 'before'),
      5000,
    );
    await tap(await open(`${c.base}/page/${plain}`), LINK);
    const plainly = await waitFn(() => direct.asked.has('link /?q=1'), 5000);
    result(
      c,
      shown.v === `http://127.0.0.1:${held.at.link}/?q=1` &&
        before === 'none' &&
        !opened.timeout &&
        !older.timeout &&
        !plainly.timeout,
      'G1.link',
      `shown=${shown.v},out_before=${before},opened=${!opened.timeout},older=${!older.timeout},plain=${!plainly.timeout}`,
      'the address shown and nothing sent, then opened by a tap; its older version opens from its corner; a page without a script opens its link at once',
    );
  } finally {
    for (const { targetId, type } of await targets())
      if (type === 'page' && targetId !== c.pg.targetId)
        await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    for (const s of servers) s.close();
    for (const id of [scripted, `${scripted}.000001`, plain]) fs.rmSync(path.join(dir, `${id}.html`), { force: true });
    await c.pg.S('Page.bringToFront');
  }
}

/**
 * G2: a Desk's pages worked in their list. On a PC, in its narrowest column (280px): half of it theirs and half the topics',
 * the line between never dragged; then, with 120px for them, a row's menu whole and each part of it under the pointer, by
 * the mouse and by the keys alone; an older version opened; a page deleted once asked, not by a press as it asks, the
 * others' times as they were. On a phone, in its sheet and on a stopped Desk's screen: the same menu whole, on its side
 * too, under a title as long as they get; Back closes what Delete… asks alone, deleting nothing, and a Forward shows nothing
 * of it; then one deleted. In that sheet, Ask the orchestrator: the page in the composer, then in what the Desk gets.
 */
async function pagesInList(c: Ctx, made: string[]) {
  const { pg } = c;
  const id = (n: number) => `${n}`.padStart(32, 'c');
  const at = (desk: string, n: number, v = '') => path.join(deskDir(c.port, desk), 'pages', `${id(n)}${v}.html`);
  /** page `n` of `desk`, updated `n` minutes ago for the `versions`th time; the third with a title of 120 characters */
  const put = (desk: string, n: number, versions = 1) => {
    fs.mkdirSync(path.dirname(at(desk, n)), { recursive: true });
    for (let v = 1; v <= versions; v++) {
      const file = at(desk, n, v < versions ? `.${`${v}`.padStart(6, '0')}` : '');
      fs.writeFileSync(
        file,
        `<!doctype html><title>${`wc page ${n} v${v}${n === 3 ? ' and a long title'.repeat(7) : ''}`.slice(0, 120)}</title>`,
      );
      const when = Date.now() / 1000 - 60 * (n + versions - v);
      fs.utimesSync(file, when, when);
      made.push(file);
    }
  };
  const row = (n: number) => `document.querySelector('[data-page="${id(n)}"]')`;
  const more = (n: number) => `${row(n)}.querySelector('[data-action="page-more"]')`;
  const menu = `document.querySelector('[data-page-list] [role="menu"]')`;
  const remove = `${menu}?.querySelector('[data-action="page-delete"]')`;
  const ok = `document.getElementById('cf-ok')`;
  const click = async (el: string) => {
    const p = await pg.at(el);
    for (const type of ['mousePressed', 'mouseReleased'])
      await pg.S('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
  };
  const open = async (n: number, press: (el: string) => Promise<unknown>) => {
    if ((await pg.until(`!!${row(n)}`, 5000)).timeout) throw env(`page ${n} not listed`);
    await press(more(n));
    if ((await pg.until(`!!${remove}`, 3000)).timeout) throw new Error(`no menu on page ${n}`);
    await sleep(300); // its fade in
  };
  /** what is wrong with the open menu ('': nothing): it isn't 8px under (or over) its ⋯, its end at that one's (a phone's
   *  5px in, off the edge); or a part of it can't be pressed, out of the window or under something */
  const hidden = (): Promise<string> =>
    pg.ev(`(() => { const m = ${menu}.getBoundingClientRect(), b = document.querySelector('[data-page] [data-expanded]').getBoundingClientRect();
      return Math.round(Math.max(m.top - b.bottom, b.top - m.bottom)) === 8 && Math.abs(m.right - b.right) <= 5 ? '' : 'off its ⋯: ' + [m.top - b.bottom, b.top - m.bottom, m.right - b.right]; })()
      + [${menu}, ...${menu}.querySelectorAll('[role="menuitem"]')].filter((e) => { e.scrollIntoView({ block: 'nearest' });
      const r = e.getBoundingClientRect(), on = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight || !e.contains(on); }).map((e) => e.textContent.slice(0, 20)).join()`);
  const focus = (): Promise<string> =>
    pg.ev(
      `(() => { const e = document.activeElement; return e.getAttribute('aria-label') ?? e.textContent.slice(0, 7); })()`,
    );
  const list = (): Promise<string> =>
    pg.ev(
      `[...document.querySelectorAll('[data-page] a > :first-child')].map((e) => e.textContent.split(' ')[2]).join()`,
    );
  const times = () =>
    made
      .filter((f) => f.startsWith(path.dirname(at('wc-h1', 1))) && fs.existsSync(f))
      .map((f) => `${path.basename(f)} ${fs.statSync(f).mtimeMs}`);

  for (let n = 1; n <= 8; n++) put('wc-h1', n, n === 1 || n === 3 ? 10 : 1);
  for (const n of [1, 3]) put(DESK, n, 10);
  await hlDesk(c, 'wc-h1');
  await mobile(pg, false);
  try {
    await pg.S('Emulation.setDeviceMetricsOverride', { width: 1040, height: 700, deviceScaleFactor: 1, mobile: false });
    await pg.ev(`localStorage.setItem('herdr_thread_w', '280'), localStorage.removeItem('herdr_topics_h'), 1`);
    await loadApp(c, '#/desk/wc-h1');
    await pg.until(`!!${row(8)}`, 5000);
    const style = (css: string) =>
      `document.head.appendChild(Object.assign(document.createElement('style'), { textContent: ${js(css)} }))`;
    // more topics and more pages than fit
    const halves: number[] =
      await pg.ev(`(() => { const s = ${style('#topics-list > :last-child::after, [data-page-list]::after { content: ""; display: block; height: 999px }')};
      const h = ['#topics-list', '[data-pages-pane]'].map((q) => document.querySelector(q).offsetHeight); s.remove(); return h; })()`);
    await pg.ev(`(${style('[data-pages-pane] { flex: none !important; height: 120px }')}, 1)`);
    const size = await pg.ev(
      `document.getElementById('topics-pane').offsetWidth + 'x' + document.querySelector('[data-pages-pane]').offsetHeight`,
    );
    const out: string[] = [];
    for (const n of [1, 2, 3, 8]) {
      await open(n, click);
      out.push(await hidden());
      await key(c, 'Escape', 'Escape', 27);
      await pg.until(`!${menu}`, 2000);
    }
    // the keys alone, from a row's link
    await pg.ev(`${row(1)}.querySelector('a').focus(), 1`);
    const steps: string[] = [];
    const press = async (k: string, vk: number) => {
      await key(c, k, k, vk);
      await sleep(250); // a menu's fade, the focus Mantine moves after it
      steps.push(await focus());
    };
    await press('Tab', 9);
    await press('Enter', 13);
    await press('ArrowDown', 40);
    await press('ArrowDown', 40);
    await press('Escape', 27);
    await press('Enter', 13);
    await press('ArrowDown', 40);
    await press('ArrowUp', 38);
    await press('Escape', 27);
    const [on, , first, second, back, , , last, again] = steps;
    const keys =
      on === 'More for wc page 1 v10' &&
      back === on &&
      again === on &&
      /^v9/.test(first) &&
      /^v8/.test(second) &&
      last === 'Delete…';
    await open(1, click);
    await click(`${menu}.querySelector('a')`);
    const targets = async (): Promise<any[]> => (await pg.cdp.send('Target.getTargets')).targetInfos;
    const older = await waitFn(async () => (await targets()).find((t) => t.title === 'wc page 1 v9'), 5000);
    if (older.v) await pg.cdp.send('Target.closeTarget', { targetId: older.v.targetId });
    await pg.S('Page.bringToFront');
    result(
      c,
      Math.abs(halves[0] - halves[1]) <= 1 &&
        size === '280x120' &&
        !out.join('') &&
        keys &&
        older.v?.url === `${c.base}/page/${id(1)}/9`,
      'G2.menu',
      `halves=${halves.join('/')},pane=${size},hidden=${js(out)},keys=${steps.join('|')},older=${older.v?.url.slice(-2) ?? 'timeout'}`,
      "a PC's 1040px window, wc-h1's topics and pages in a 280px column: half its height each, with more of both than fit; the pages 120px high: the ⋯ of the first (10 versions), the next two (the third: 10 versions, a title of 120 characters) and the last row opens a menu 8px from it, " +
        'whole in the window, each part of it under the pointer; by the keys alone: Tab to ⋯, Enter, ↓ to v9 and v8, Escape back to that ⋯, ↑ from v9 round to Delete…, Escape again; a click on v9 opens it in a tab of its own',
    );

    const before = times();
    await open(2, click);
    // Delete pressed in the frame it asks in: a double tap's second
    await pg.ev(
      `new Promise((r) => { ${remove}.click(); const f = () => { const b = ${ok}; if (!b) return requestAnimationFrame(f); b.click(); r(1); }; f(); })`,
    );
    await sleep(600);
    const early = !(await pg.ev(`!!${ok}`)) || !fs.existsSync(at('wc-h1', 2));
    await click(ok);
    const gone = await pg.until(`!${ok} && !${row(2)}`, 5000);
    const left = before.filter((f) => !f.startsWith(id(2)));
    result(
      c,
      !early && !gone.timeout && js(times()) === js(left) && (await list()) === '1,3,4,5,6,7,8',
      'G2.delete',
      `early=${early},gone=${ms(gone)},left=${await list()},times=${js(times()) === js(left) ? 'same' : 'moved'}`,
      "Delete… in the second row's ⋯, and Delete pressed the moment it asks: nothing goes, it still asks; 0.6s on, a click on Delete deletes that page within 5s, the others' files and times as they were",
    );
  } finally {
    await pg.ev(`localStorage.removeItem('herdr_thread_w'), 1`);
    await mobile(pg, true);
  }

  // a phone: `there`, what the list is in, stays as Back closes what Delete… asks
  for (const [name, desk, there] of [
    ['sheet', 'wc-h1', '[data-topic-sheet]'],
    ['stopped', DESK, '#btn-desk-start'],
  ]) {
    const hash = `#/desk/${desk}`;
    await pg.goto(desk === DESK ? '#/desk/wc-h1' : BASE); // where a Back too many would land
    await loadApp(c, hash);
    const tap = (el: string) => pg.tapEl(el);
    if (name === 'sheet') {
      for (const el of ['[data-action="topics-sheet"]', '[data-topic-sheet] [role="tab"]:last-child']) {
        if ((await pg.until(`!!document.querySelector(${js(el)})`, 5000)).timeout) throw env(`not there: ${el}`);
        await tap(`document.querySelector(${js(el)})`);
      }
    }
    // on its side first
    await pg.S('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 3, mobile: true });
    await pg.until('innerWidth === 844', 3000);
    await sleep(300); // laid out: a row scrolled into view before is out of the list's view once it shrinks
    await open(3, tap);
    const side = await hidden();
    await tap(more(3));
    await pg.until(`!${menu}`, 2000);
    await mobile(pg, true);
    await open(1, tap);
    const out = side + (await hidden());
    await tap(remove);
    const asks = await pg.until(`!!${ok}`, 3000);
    await sleep(600);
    await pg.ev('history.back()'); // the phone's Back
    const back = await pg.until(`!${ok} && history.state?.confirm === undefined`, 3000);
    await pg.ev('history.forward()');
    await sleep(500);
    const passed = await pg.ev(`!${ok} && history.state?.confirm === undefined`);
    const stays = (await pg.ev(`!!document.querySelector(${js(there)}) && !!${row(1)}`)) && (await pg.hash()) === hash;
    const kept = fs.existsSync(at(desk, 1));
    await open(1, tap);
    await tap(remove);
    await pg.until(`!!${ok}`, 3000);
    // a version as it asks: it asks again, with that (the app hears of it by another page's deletion)
    put(desk, 1, 11);
    put(desk, 9);
    await api(c, 'DELETE', `/api/orchestrators/${desk}/pages/${id(9)}`);
    await pg.until(
      `!!document.querySelector('[data-page="${id(1)}"] [data-action="page-more"][aria-label*="v11"]')`,
      5000,
    );
    await sleep(600);
    await tap(ok);
    const again = await pg.until(`${ok}?.closest('[role="dialog"]').textContent.includes('11 versions')`, 3000);
    await sleep(600);
    const asks2 = fs.existsSync(at(desk, 1)) && (await pg.ev(`!!${ok}`));
    await tap(ok);
    const gone = await pg.until(`!${ok} && !${row(1)}`, 5000);
    // a keyboard's Escape, one thing a press: the ticks, then the sheet (a stopped Desk's list is no sheet)
    const sees = `[!!document.querySelector('[data-page] input'), !!document.querySelector(${js(there)})].join()`;
    const esc: string[] = [];
    if (name === 'sheet') {
      await tap(`document.querySelector('[data-action="pages-select"]')`);
      await pg.until(`!!document.querySelector('[data-page] input')`, 2000);
    }
    const still = (await pg.ev(`!!document.querySelector(${js(there)})`)) && (await pg.hash()) === hash;
    for (let i = 0; name === 'sheet' && i < 2; i++) {
      await key(c, 'Escape', 'Escape', 27);
      await sleep(400);
      esc.push(await pg.ev(sees));
    }
    result(
      c,
      !out &&
        !again.timeout &&
        asks2 &&
        ['', 'false,true|false,false'].includes(esc.join('|')) &&
        !asks.timeout &&
        !back.timeout &&
        passed &&
        stays &&
        kept &&
        !gone.timeout &&
        still &&
        !fs.existsSync(at(desk, 1)),
      `G2.${name}`,
      `hidden=${js(out)},back=${ms(back)},passed=${passed},stays=${stays},kept=${kept},again=${ms(again)}:${asks2},gone=${ms(gone)},still=${still},esc=${esc.join('|')}`,
      `a phone, ${name === 'sheet' ? "wc-h1's Pages tab" : `${DESK}'s stopped screen`}: a page's ⋯ opens its menu whole, on its side (844x390) under a title of 120 characters too; Back closes what Delete… asks within 3s, a Forward passes it by, the page kept and ${there} on ${hash} still there; asked again, with a version put meanwhile, Delete asks once more, with that; then it deletes the page within 5s, that screen staying${name === 'sheet' ? '; Escape stops selecting, a second one closes the sheet' : ''}`,
    );
  }

  // from the sheet's list to the composer, and what the Desk gets
  await loadApp(c, '#/desk/wc-h1');
  for (const el of ['[data-action="topics-sheet"]', '[data-topic-sheet] [role="tab"]:last-child']) {
    if ((await pg.until(`!!document.querySelector(${js(el)})`, 5000)).timeout) throw env(`not there: ${el}`);
    await pg.tapEl(`document.querySelector(${js(el)})`);
  }
  await open(3, (el) => pg.tapEl(el));
  await pg.tapEl(`${menu}.querySelector('[data-action="page-ask"]')`);
  const quoted = await pg.until(
    `!document.querySelector('[data-topic-sheet]') && !!document.getElementById('composer-quote')`,
    3000,
  );
  await sleep(600); // a sheet's and a menu's focus return, had they one
  const at3 = await pg.ev(`[document.activeElement.id, location.hash].join()`);
  const mark = await hlMark(c, 'wc-h1');
  await compose(c, 'why?');
  const title = `wc page 3 v10${' and a long title'.repeat(7)}`.slice(0, 120).trim();
  const line = `> Page: ${title} (id ${id(3)})`;
  const sent = await waitFn(
    async () => (await hlItemsSince(c, 'wc-h1', mark)).find((i) => i.kind === 'user' && i.text.includes('why?')),
    8000,
  );
  const drawn = await pg.until(
    `[...document.querySelectorAll('#chat-log [data-quote-of="page"]')].at(-1)?.textContent.includes(${js(title)}) && !document.getElementById('composer-quote')`,
    8000,
  );
  result(
    c,
    !quoted.timeout && at3 === 'pane-input,#/desk/wc-h1' && sent.v?.text === `${line}\n\nwhy?` && !drawn.timeout,
    'G2.ask',
    `quoted=${ms(quoted)},focus=${at3},sent=${js(sent.v?.text ?? 'timeout')},drawn=${ms(drawn)}`,
    "a phone, wc-h1's Pages tab: Ask the orchestrator in a page's ⋯ closes the sheet within 3s, the composer focused with the page over it; 'why?' sent reaches the transcript as '> Page: <title> (id <id>)', a blank line and the words within 8s, and the chat shows the page's title over them",
  );
}

export async function g2(c: Ctx) {
  const made: string[] = [];
  try {
    await pagesInList(c, made);
  } finally {
    for (const f of made) fs.rmSync(f, { force: true });
    await mobile(c.pg, true);
    await c.pg.goto(BASE);
  }
}
