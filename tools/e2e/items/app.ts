import fs from 'node:fs';
import path from 'node:path';
import { api, type Ctx, paneOf, reportLess, result } from '../fixtures.ts';
import { previewCtl } from '../preview.ts';
import { BASE, cachesJs, loadApp, swState } from '../probes.ts';
import { enc, env, js, ms, sleep, waitFn } from '../util.ts';
import { settingsGeneral } from './settings.ts';

export async function p1(c: Ctx) {
  const m = await fetch(`${c.base}/manifest.webmanifest`);
  const ct = m.headers.get('content-type') ?? '';
  const icons: any[] = (await m.json()).icons ?? [];
  const fetchType = async (u: string) => {
    const r = await fetch(new URL(u, `${c.base}/`));
    return `${r.status}:${r.headers.get('content-type')}`;
  };
  const got = await Promise.all(icons.map((i) => fetchType(i.src)));
  const maskable = icons.filter((i) => i.purpose === 'maskable').length;
  const dom = await c.pg.ev(
    `[document.querySelectorAll('link[rel=manifest]').length, document.querySelectorAll('meta[name=apple-mobile-web-app-capable]').length]`,
  );
  const links: string[] = await c.pg.ev(
    `[...document.querySelectorAll('link[rel~=icon], link[rel=apple-touch-icon]')].map((l) => l.href)`,
  );
  const linked = await Promise.all(links.map(fetchType));
  result(
    c,
    m.status === 200 &&
      ct.startsWith('application/manifest+json') &&
      got.length === 3 &&
      got.every((g) => g === '200:image/png') &&
      maskable === 1 &&
      dom.join() === '1,1' &&
      linked.length === 3 &&
      linked.every((g) => g.startsWith('200:image/')),
    'P1',
    `manifest=${m.status}:${ct},icons=${got.join('+')},maskable=${maskable},link/meta=${dom.join('/')},links=${linked.join('+')}`,
    'manifest 200 application/manifest+json; 3 icons 200 image/png, 1 maskable; 1 link[rel=manifest], 1 apple-mobile-web-app-capable; 3 icon links (ico, svg, apple-touch) 200 image/*',
  );
}

export async function p2(c: Ctx) {
  const { vite, swName, assets } = c.build;
  const re = vite ? /^herdr-yoicks-[0-9a-f]{8}$/ : /^herdr-yoicks-v\d+$/;
  const st = await c.pg.until(`${swState(1000)}.then((s) => s === 'activated' && s)`, 15_000, 200);
  await loadApp(c); // a ?token= navigation through the active SW: it must not be cached
  await sleep(1500);
  const { ks, urls } = await c.pg.ev(cachesJs);
  const paths = urls.map((u: string) => {
    const x = new URL(u);
    return x.pathname + x.search;
  });
  const missing = assets.filter((a) => !paths.includes(a));
  const q = paths.filter((p: string) => p.includes('?'));
  result(
    c,
    !st.timeout &&
      ks.length === 1 &&
      ks[0] === swName &&
      re.test(swName) &&
      paths.length === assets.length &&
      !missing.length &&
      !q.length,
    'P2.sw',
    `build=${vite ? 'vite' : 'legacy'},sw=${st.v},caches=${ks.join('+')},cached=${paths.length},assets=${assets.length},missing=${missing.join('+') || 0},query=${q.length}`,
    `activated; one cache = sw.js's name ~ ${re}; cached URLs = the asset list; none with '?'`,
  );

  // offline reload: the page and the SW both offline (CDP network emulation is per target)
  const sw = (await c.pg.cdp.send('Target.getTargets')).targetInfos.find(
    (t: any) => t.type === 'service_worker' && t.url.startsWith(c.base),
  );
  const swSid =
    sw && (await c.pg.cdp.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).sessionId;
  const net = (offline: boolean, sid?: string) =>
    c.pg.cdp.send(
      'Network.emulateNetworkConditions',
      { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
      sid,
    );
  if (swSid) {
    await c.pg.cdp.send('Network.enable', {}, swSid);
    await net(true, swSid);
  }
  await net(true, c.pg.sid);
  const fails0 = c.pg.swFails;
  const t0 = Date.now();
  await c.pg.S('Page.reload');
  const app = await c.pg.until(`document.readyState === 'complete' && !!document.getElementById('app')`, 8000);
  const viaSw = c.pg.resps.some((r) => r.t >= t0 && r.type === 'Document' && r.sw);
  const pageNet = await c.pg.ev(`fetch('/healthz').then(() => 'online', () => 'offline')`);
  await net(false, c.pg.sid);
  if (swSid) {
    await net(false, swSid);
    await c.pg.cdp.send('Target.detachFromTarget', { sessionId: swSid });
  }
  result(
    c,
    !app.timeout && viaSw && pageNet === 'offline' && c.pg.swFails > fails0,
    'P2.offline',
    `app=${!app.timeout},docFromSW=${viaSw},page=${pageNet},swNetFails=${c.pg.swFails - fails0}`,
    'offline reload (page and SW offline) still renders #app',
  );
  await loadApp(c);

  const cc = async (p: string) => (await fetch(c.base + p)).headers.get('cache-control') ?? '';
  const sws = await cc('/sw.js');
  const root = await cc('/');
  const js1 = vite ? await cc(`/assets/index-${c.build.hash}.js`) : 'n/a';
  result(
    c,
    sws.includes('no-cache') && root.includes('no-cache') && (!vite || js1.includes('immutable')),
    'P2.headers',
    `sw.js=${sws},/=${root},assets=${vite ? js1 : 'legacy:no-/assets'}`,
    'Cache-Control: /sw.js and / no-cache; /assets/*.js immutable (Vite build only)',
  );
}

// The old build (P2.old, P2.downgrade) is a legacy one or an earlier Vite build; the
// new one (P2.upgrade) a Vite build. P2.old records what it was served in the reused --profile, and
// the next two compare against that record: the upgrade must be served another cache and BUILD, the
// downgrade the recorded ones again. Without a record they fail.
export async function p2Round(c: Ctx, id: string) {
  if (id === 'P2.upgrade' && !c.build.vite) {
    result(c, false, id, 'ENV:legacy-build-served', `${id} needs the vite build served (see the S0 old-SW round trip)`);
    return;
  }
  const re = c.build.vite ? /^herdr-yoicks-[0-9a-f]{8}$/ : /^herdr-yoicks-v\d+$/;
  const st = await c.pg.until(`${swState(1000)}.then((s) => s === 'activated' && s)`, 15_000, 200);
  if (id !== 'P2.old')
    for (let i = 0; i < 2; i++) {
      await c.pg.load(`${c.base}/${BASE}`);
      await sleep(1500);
    }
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
  const appBuild = c.build.vite
    ? c.build.hash
    : (await (await fetch(`${c.base}/app.js`)).text()).match(/BUILD\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const served = { cache: c.build.swName, build: appBuild ?? '' };
  const recFile = path.join(c.rec.chrome?.dir ?? c.rec.dir, 'e2e-p2-old.json');
  let old: typeof served | null = null;
  if (id === 'P2.old') fs.writeFileSync(recFile, js(served));
  else
    try {
      old = JSON.parse(fs.readFileSync(recFile, 'utf8'));
    } catch {
      /* no P2.old in this profile */
    }
  // An upgrade renames the cache; BUILD (the JS hash) may stay, e.g. for a CSS-only change.
  const round =
    id === 'P2.old' ||
    (old !== null &&
      (id === 'P2.upgrade' ? old.cache !== served.cache : old.cache === served.cache && old.build === served.build));
  result(
    c,
    round &&
      !st.timeout &&
      ks.length === 1 &&
      ks[0] === c.build.swName &&
      re.test(ks[0]) &&
      !n404.length &&
      (id !== 'P2.downgrade' || build === appBuild),
    id,
    `served=${served.build}/${served.cache}${id === 'P2.old' ? '(recorded)' : `,old=${old ? `${old.build}/${old.cache}` : 'none'}`},sw=${st.v},caches=${ks.join('+')},404=${n404.join('+') || 0}${id === 'P2.downgrade' ? `,build=${build}` : ''}`,
    `only sw.js's cache (${re}) after ${id === 'P2.old' ? 'install' : '2 reloads'}; no 404${id === 'P2.old' ? '' : `; P2.old's record in the profile, and ${id === 'P2.upgrade' ? 'another cache' : 'its cache and BUILD again'}`}${id === 'P2.downgrade' ? '; Settings shows the old BUILD' : ''}`,
  );
}

export async function p3(c: Ctx) {
  const less = c.rec.names.less;
  const nav = async (url: string, want: string) => {
    await c.pg.goto(BASE);
    await c.pg.ev(
      `navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', url: ${js(url)} } })), 1`,
    );
    return c.pg.until(`location.hash === ${js(want)}`, 2000);
  };
  const a = await nav(`#/pane/${enc(less)}`, `#/pane/${enc(less)}`);
  const o = (await api(c, 'GET', '/api/state')).orchestrators.find((x: any) => x.paneId && x.name.startsWith('wc-'));
  const b = o ? await nav(`#/pane/${enc(o.paneId)}`, `#/desk/${enc(o.name)}`) : null;
  result(
    c,
    !a.timeout && !b?.timeout,
    'P3',
    `pane=${a.timeout ? 'timeout' : `${a.ms}ms`},orch=${b ? (b.timeout ? 'timeout' : `${b.ms}ms`) : 'n/a(none running)'}`,
    "SW 'navigate' message -> hash within 2s; an orchestrator's pane -> its #/desk/<name>",
  );
}

export async function p12(c: Ctx) {
  const p = c.preview;
  if (!p) {
    result(
      c,
      false,
      'P12',
      `ENV:no-preview.json-for-${c.port}`,
      'needs a preview started by `main.ts preview start` (to stop/start it)',
    );
    return;
  }
  const { pg } = c;
  await pg.goto(`#/pane/${enc(c.rec.names.shell)}`);
  await pg.until(`document.getElementById('term-live')?.textContent.length > 0`, 8000);
  await sleep(1000);
  const banner = `document.getElementById('reconnect-banner').classList.contains('visible')`;
  try {
    // the link drops when the bridge's socket closes, not at the stop: its shutdown first lets open requests end (up to
    // 3 s), so the banner is timed from that close, as Chrome saw it
    const shownBefore = await pg.ev(banner);
    const t0 = Date.now();
    await previewCtl(p, 'stop'); // back once the bridge has exited
    const closed = await waitFn(() => pg.wsClosed.find((t) => t >= t0), 2000);
    const from = Date.now();
    const b = closed.timeout ? null : await waitFn(() => pg.ev(banner), 2000 - (from - closed.v));
    const after = b && !b.timeout ? from + b.ms - closed.v : null; // the close to the banner seen, polls included
    result(
      c,
      !shownBefore && after !== null && after <= 2000,
      'P12.banner',
      `${shownBefore ? 'shown-before-stop,' : ''}closed=${closed.timeout ? 'none' : `${closed.v - t0}ms`},banner=${after === null ? 'timeout' : `${after}ms`}`,
      'the reconnect banner, hidden before the stop, shows within 2s of the socket closing as the preview stops',
    );
    const t1 = Date.now();
    await previewCtl(p, 'start');
    const gone = await waitFn(() => pg.ev(`!(${banner})`), 16_000 - (Date.now() - t1));
    const tUp = Date.now();
    const watch = pg.wsSent.filter((f) => f.t >= t1 && /"type":"watch_/.test(f.payload)).length;
    result(
      c,
      !gone.timeout && watch >= 1,
      'P12.reconnect',
      `bannerGone=${gone.timeout ? 'timeout' : `${tUp - t1}ms`},watchSent=${watch}`,
      'after start the banner hides within 16s and >= 1 watch_* is sent',
    );
    const ping = await waitFn(() => pg.wsSent.some((f) => f.t >= t1 && /"type":"ping"/.test(f.payload)), 31_000);
    result(
      c,
      !ping.timeout,
      'P12.ping',
      `ping=${ping.timeout ? 'none' : `${Date.now() - tUp}ms`}`,
      '>= 1 ping within 31s of reconnecting',
    );
  } finally {
    await previewCtl(p, 'start'); // never leave the preview down (no-op when running)
  }
}

export async function p13(c: Ctx) {
  const { pg } = c;
  await pg.ev(`localStorage.removeItem('herdr_token')`);
  await pg.load('about:blank'); // the connect link (the QR's) opens a page afresh: from the app's own page it would only move the fragment
  const t = Date.now();
  await pg.S('Page.navigate', { url: `${c.base}/#token=${enc(c.token)}` });
  const s = await pg.until(
    `!location.hash.includes('token') && localStorage.getItem('herdr_token') === ${js(c.token)}`,
    1000 - (Date.now() - t),
    20,
  );
  result(
    c,
    !s.timeout,
    'P13.strip',
    `in=${s.timeout ? 'timeout' : `${Date.now() - t}ms`}`,
    "within 1s the connect link's #token= is gone from the URL and stored in localStorage",
  );

  await pg.load(`${c.base}/?token=wc-invalid-token${BASE}`);
  const bad = await pg.until(
    `(() => { const s = document.querySelector('#screen-login .login-subtitle')?.textContent ?? ''; return /invalid|expired|could not/i.test(s) && s; })()`,
    5000,
  );
  result(
    c,
    !bad.timeout,
    'P13.bad-token',
    `message=${bad.v || 'none'}`,
    'an invalid token shows the token screen with a message',
  );

  await loadApp(c, '#/settings');
  await settingsGeneral(pg);
  await pg.until(`!!document.getElementById('btn-clear-token')`, 5000);
  // the config, read in after the sheet opens, comes in above it: once it is there, the button stays where it is tapped
  const config = await pg.until(
    `[...document.querySelectorAll('#settings-general .settings-section-title')].some((t) => t.textContent === 'Bridge')`,
    5000,
  );
  if (config.timeout) throw env('Settings showed no config (its Bridge section) within 5s');
  const t0 = await pg.tapEl(`document.getElementById('btn-clear-token')`);
  const gone = await pg.until(`localStorage.getItem('herdr_token') === null`, 1000);
  await sleep(5000);
  const conns = pg.wsCreated.filter((t) => t >= t0).length;
  result(
    c,
    !gone.timeout && conns === 0,
    'P13.signout',
    `tokenNull=${!gone.timeout},wsOpened5s=${conns}`,
    'sign out: token null, then no WebSocket for 5s',
  );
  await loadApp(c);
}

export async function p17(c: Ctx) {
  const [h, vv] = await c.pg.ev(
    `[parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-height')), visualViewport.height]`,
  );
  result(
    c,
    Math.abs(h - vv) <= 1,
    'P17',
    `--app-height=${h},visualViewport=${vv}`,
    'at 390x844 --app-height = visualViewport.height (+-1)',
  );
  // a pinch zoom shrinks visualViewport.height, not the screen: the shell keeps its height
  await c.pg.S('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
  try {
    const z = (
      await c.pg.until(
        `visualViewport.scale === 2 && [parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-height')), visualViewport.height]`,
        2000,
      )
    ).v;
    result(
      c,
      !!z && Math.abs(z[0] - h) <= 1,
      'P17.zoom',
      `--app-height=${z?.[0]},visualViewport=${z?.[1]}`,
      'zoomed x2, --app-height stays the unzoomed height (+-1)',
    );
  } finally {
    await c.pg.S('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
  }
}

/** P4-T1: notifications on and permitted, the page hidden: wc-less reported blocked -> one OS notification tagged
 *  with its pane id; opening the pane closes it. (Other agents' notifications may come and go: only this tag counts.) */
export async function p4t1(c: Ctx) {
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
    // The evidence for a miss: wc-less before the report (already blocked:
    // herdr sends no event), the pushes that reached the page, the page notifications the app fell back to (not in
    // getNotifications), the service worker's state, and the WebSockets opened meanwhile (a reconnect drops a push).
    const before = (await paneOf(c, less))?.agent?.status;
    await pg.ev(
      '(() => { const N = window.__wcN ??= Notification; window.__wcPage = 0; window.Notification = class extends N { constructor(...a) { super(...a); window.__wcPage++; } }; })()',
    );
    const t0 = Date.now();
    await reportLess(c, 'blocked');
    const n = await pg.until(`${tagged}.then((k) => k === 1)`, 10_000, 200);
    const diag = await pg.ev(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the page's template literal, run there
      "navigator.serviceWorker.getRegistration().then((r) => `page=${window.__wcPage},sw=${r ? (r.active?.state ?? 'no-active') + (r.installing ? '+installing' : '') + (r.waiting ? '+waiting' : '') : 'none'},hidden=${document.hidden},perm=${Notification.permission},set=${localStorage.getItem('herdr_notifications')}`)",
    );
    const wsNew = pg.wsCreated.filter((t) => t >= t0).length;
    const pushes = pg.wsRecv
      .filter((f) => f.t >= t0 && f.msg?.type === 'agent_status' && f.msg.paneId === less)
      .map((f) => `${f.msg.from}>${f.msg.to}@${f.t - t0}ms`);
    await pg.cdp.send('Target.activateTarget', { targetId: pg.targetId });
    await pg.until('!document.hidden', 3000);
    await pg.ev(`location.hash = ${js(`#/pane/${enc(less)}`)}`);
    const z = await pg.until(`${tagged}.then((k) => k === 0)`, 2000);
    result(
      c,
      !n.timeout && !z.timeout,
      'P4-T1',
      `notif=${ms(n)},cleared=${ms(z)},pushes=${pushes.join('+') || 'none'},before=${before},${diag},wsNew=${wsNew}`,
      'hidden page: wc-less reported blocked -> 1 OS notification tagged with its pane id within 10s; opening the pane clears it within 2s',
    );
  } finally {
    await pg.ev('window.__wcN && (window.Notification = window.__wcN)');
    await pg.ev(
      prev === null
        ? `localStorage.removeItem('herdr_notifications')`
        : `localStorage.setItem('herdr_notifications', ${js(prev)})`,
    );
    await pg.cdp.send('Target.activateTarget', { targetId: pg.targetId });
    if (other) await pg.cdp.send('Target.closeTarget', { targetId: other.targetId }).catch(() => {});
    await reportLess(c, 'idle');
    await sleep(500);
    await pg.goto(BASE);
  }
}
