import fs from 'node:fs';
import path from 'node:path';
import { mobile, type Page } from '../cdp.ts';
import { api, type Ctx, result } from '../fixtures.ts';
import { deskDir } from '../preview.ts';
import { BASE, DESKS_BTN } from '../probes.ts';
import { env, js, ms, previewDir, sleep, waitFn } from '../util.ts';
import { hlView } from './headless.ts';

/** Settings' General part (Settings opens on its Desks, on the Desk on screen): its sections in sight. */
export async function settingsGeneral(pg: Page): Promise<void> {
  const part = `document.querySelector('#screen-settings [data-part=general]')`;
  // its tap, until General shows: the sheet may still be sliding up, or a toast lying over it (they go after 4s)
  for (let i = 0; i < 3; i++) {
    if ((await pg.until(`!!${part}`, 5000)).timeout) break;
    await pg.uncovered(part, await pg.at(part));
    await pg.tapEl(part);
    if (!(await pg.until(`!!document.getElementById('settings-general')`, 2000)).timeout) return;
  }
  throw env(
    `no General in Settings: ${await pg.ev(`location.hash + ' ' + (document.getElementById('screen-settings')?.innerText.slice(0, 200) ?? '(no Settings)')`)}`,
  );
}

export async function p16(c: Ctx) {
  const { pg } = c;
  const prev = await pg.ev(`localStorage.getItem('herdr_notifications')`);
  await pg.ev(`localStorage.setItem('herdr_notifications', 'false')`);
  await pg.goto(BASE);
  await pg.goto('#/settings');
  await settingsGeneral(pg);
  await pg.until(`!!document.getElementById('toggle-notif')`, 3000);
  await pg.tapEl(`document.querySelector('.toggle')`);
  const tog = await pg.until(`localStorage.getItem('herdr_notifications') === 'true'`, 1000);
  await pg.ev(
    prev === null
      ? `localStorage.removeItem('herdr_notifications')`
      : `localStorage.setItem('herdr_notifications', ${js(prev)})`,
  );
  result(c, !tog.timeout, 'P16.toggle', `stored=${!tog.timeout}`, "the notification toggle stores 'true'");

  const rows: Array<[string, string]> = await pg.ev(
    `[...document.querySelectorAll('.settings-row')].map((r) => [r.querySelector('.settings-row-label')?.textContent ?? '', r.querySelector('.settings-row-value')?.textContent ?? ''])`,
  );
  const hv = rows.find(([l]) => l === 'herdr version')?.[1];
  const { herdr } = await api(c, 'GET', '/api/state');
  const want = `${herdr.version} (protocol ${herdr.protocol})`;
  result(
    c,
    hv === want,
    'P16.herdr',
    `shown=${hv},state=${want}`,
    "herdr version = /api/state's '<version> (protocol <n>)'",
  );

  if (c.build.vite) {
    // ' cache X' lands a moment after the render (caches.keys() is async)
    const re = /\(([^)]+)\) cache ([0-9a-f]{8}|-)$/;
    const text = (
      (
        await pg.until(
          `(() => { const t = document.getElementById('app-version')?.textContent.trim() ?? ''; return ${re}.test(t) && t; })()`,
          3000,
        )
      ).v || (await pg.ev(`document.getElementById('app-version')?.textContent ?? ''`))
    ).trim();
    const m = text.match(re);
    const cache = c.build.swName.slice(-8);
    result(
      c,
      !!m && m[1] === c.build.hash && m[2] === cache,
      'P16.version',
      `shown=${text},index=${c.build.hash},sw=${cache}`,
      "#app-version '(BUILD) cache XXXXXXXX': BUILD = index.html's /assets/index-<hash>.js, cache = sw.js's CACHE_VERSION suffix",
    );
  } else {
    const text = rows.find(([l]) => l === 'App version')?.[1] ?? '';
    const appBuild = (await (await fetch(`${c.base}/app.js`)).text()).match(/BUILD\s*=\s*['"]([^'"]+)['"]/)?.[1];
    result(
      c,
      text.match(/\(([^)]+)\)/)?.[1] === appBuild,
      'P16.version',
      `legacy,shown=${text},app.js=${appBuild}`,
      "legacy build: the App version's (BUILD) = app.js's BUILD (no cache part before S0)",
    );
  }
}

/** S1: Settings in front of the screen it came from, from ⚙: at the rail's bottom, a phone's in its drawer of Desks (its
 *  topbar's square opens it), a PC's in its sidebar. Phone (390x844): on BASE it opens over the whole screen; ✕ and Back
 *  close it back to the same Desk node (its drawer shown again, the entry it was opened from), the history as it was.
 *  PC (1280, the sidebar beside it): a centered 980px dialog; Escape closes it, and so does a click outside it. */
export async function s1(c: Ctx) {
  const { pg } = c;
  const SC = `document.getElementById('screen-desk-stopped')`;
  const SHEET = `document.querySelector('.settings-sheet')`;
  const GEAR = `document.querySelector('[data-desk-drawer] #desk-rail #btn-settings')`;
  await pg.goto(BASE);
  await pg.until(`!!${SC}`, 5000);
  await pg.ev(`window.__wcSc = ${SC}, 1`);
  const drawer = async (): Promise<void> => {
    if (await pg.ev(`!!${GEAR}`)) return; // shown again by the close before
    await pg.tapEl(DESKS_BTN);
    await pg.until(`!!${GEAR}`, 3000);
    await sleep(400); // its slide-in
  };
  await drawer();
  const corner = (p: { x: number; y: number }, h: number) => p.x <= 68 && p.y >= h - 60; // its center: the rail's last 44px button
  const gp = await pg.at(GEAR);
  const cycle = async (close: () => Promise<unknown>) => {
    await drawer();
    await pg.tapEl(GEAR);
    const open = await pg.until(`location.hash === '#/settings' && !!${SHEET}`, 3000);
    await sleep(400); // its slide-up
    const [top, bottom, width] = await pg.ev(
      `(() => { const r = ${SHEET}.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom), Math.round(r.width)]; })()`,
    );
    await close();
    const closed = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
    const [same, len] = await pg.ev(`[${SC} === window.__wcSc, history.length]`);
    return { open, closed, top, bottom, width, same, len };
  };
  const a = await cycle(() => pg.tapEl(`document.getElementById('btn-settings-close')`));
  const b = await cycle(() => pg.ev('history.back()'));
  result(
    c,
    corner(gp, 844) &&
      !a.open.timeout &&
      a.top === 0 &&
      a.bottom === 844 &&
      a.width === 390 &&
      !a.closed.timeout &&
      a.same,
    'S1.phone',
    `gear=${Math.round(gp.x)},${Math.round(gp.y)},open=${ms(a.open)},sheet=${a.top}..${a.bottom}x${a.width},closed=${ms(a.closed)},sameNode=${a.same}`,
    `${BASE}: the ⚙ of its drawer of Desks (the rail's bottom: x<=68, y>=784) opens #/settings over the whole screen (0..844, 390 wide); ✕ closes it within 3s back to the same #screen-desk-stopped`,
  );
  result(
    c,
    !b.open.timeout && !b.closed.timeout && b.same && b.len === a.len,
    'S1.back',
    `closed=${ms(b.closed)},sameNode=${b.same},history=${a.len}->${b.len}`,
    'Back closes it too, the Desk as it was; opening and closing again leaves history.length as it was',
  );
  const click = async (x: number, y: number) => {
    for (const type of ['mousePressed', 'mouseReleased'])
      await pg.S('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  };
  const esc = async () => {
    for (const type of ['keyDown', 'keyUp'])
      await pg.S('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  };
  await pg.goto(BASE); // its drawer, shown again by the close, closed: a PC draws none
  await mobile(pg, false);
  try {
    await pg.goto(BASE);
    const gear = `document.querySelector('#sidebar #btn-settings')`;
    await pg.until(`!!${gear}`, 3000);
    const g = await pg.at(gear);
    await click(g.x, g.y);
    const open = await pg.until(`location.hash === '#/settings' && !!${SHEET}`, 3000);
    await sleep(400);
    const [left, width] = await pg.ev(
      `(() => { const r = ${SHEET}.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; })()`,
    );
    await esc();
    const escaped = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
    await click(g.x, g.y);
    await pg.until(`!!${SHEET}`, 3000);
    await sleep(400);
    await click(100, 800); // outside it (over the sidebar: a modal's backdrop covers it)
    const outside = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
    const rail = await pg.ev(`Math.round(document.getElementById('desk-rail').getBoundingClientRect().right)`);
    result(
      c,
      g.x < rail &&
        g.y >= 844 - 60 &&
        !open.timeout &&
        width === 980 &&
        Math.abs(left - (1280 - 980) / 2) <= 1 &&
        !escaped.timeout &&
        !outside.timeout,
      'S1.wide',
      `gear=${Math.round(g.x)},${Math.round(g.y)},open=${ms(open)},x=${left}+${width},escape=${ms(escaped)},outside=${ms(outside)}`,
      "1280px: the rail's ⚙ (its bottom: x within the rail, y>=784) opens a centered 980px dialog; Escape closes it, and so does a click outside it, within 3s each",
    );
  } finally {
    await mobile(pg, true);
  }
}

/** S2: a Desk's desk.json edited at the PC (wc-o2's label): Settings names what the bridge hasn't taken up and restarts
 *  it; the bridge comes back as the same process on the new config, and the page reconnects. The file is put back, with
 *  one more restart. */
export async function s2(c: Ctx) {
  const { pg } = c;
  if (!c.preview) throw env("no preview record: S2 edits wc-o2's desk.json and restarts the preview");
  const dir = previewDir(c.preview.port);
  const file = path.join(deskDir(c.preview.port, 'wc-o2'), 'desk.json');
  const before = fs.readFileSync(file, 'utf8');
  const pid = (): string => fs.readFileSync(path.join(dir, 'state', 'bridge.pid'), 'utf8').trim();
  const labelOf = async (): Promise<string | undefined> => (await hlView(c, 'wc-o2'))?.label;
  /** the bridge back, with `label` on wc-o2 and nothing left to take up */
  const applied = (label: string, wait: number) =>
    waitFn(
      async () => {
        try {
          const st = await api(c, 'GET', '/api/state');
          return st.orchestrators.find((o: any) => o.name === 'wc-o2')?.label === label && st.configStale.length === 0;
        } catch {
          return false;
        } // down for a moment
      },
      wait,
      200,
    );
  const was = await labelOf();
  const label = `wc-s2-${Date.now() % 100000}`;
  const pid0 = pid();
  let failed: unknown; // thrown after the file is put back: a throw from a finally would hide it
  try {
    fs.writeFileSync(file, js({ ...JSON.parse(before), label }, null, 1));
    await pg.goto(BASE);
    await pg.goto('#/settings');
    const told = await pg.until(
      `document.getElementById('config-stale')?.textContent.includes('the Desks') && !!document.getElementById('btn-restart-bridge')`,
      5000,
    );
    const untouched = (await labelOf()) === was; // not before the restart
    // scrolled to the sheet's end and then back into view, the banner is clear of the sheet's header (the header
    // stands outside what scrolls: under a sticky one, what is scrolled into view lands beneath it)
    const clear =
      await pg.ev(`(async () => { const b = document.getElementById('config-stale'), body = b.closest('.settings-sheet-body');
      const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (!body) return false;
      body.scrollTop = body.scrollHeight; await frames();
      const down = body.scrollTop > 0;
      b.scrollIntoView({ block: 'nearest' }); await frames();
      // by its place, and by what is drawn at its top not being the header (a toast of an item before may lie over
      // it for a moment: that isn't this check's)
      const header = document.querySelector('.settings-sheet-head'), r = b.getBoundingClientRect(), head = header.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 6);
      return down && r.top >= head.bottom - 1 && !header.contains(hit) ? true
        : 'down=' + down + ',top=' + r.top + ',head=' + head.bottom + ',hit=' + (hit?.id || hit?.className) + ',scroll=' + body.scrollHeight + '/' + body.clientHeight; })()`);
    await pg.tapEl(`document.getElementById('btn-restart-bridge')`);
    await pg.until(`!!document.getElementById('cf-ok')`, 3000);
    const t = Date.now();
    await pg.tapEl(`document.getElementById('cf-ok')`);
    const back = await applied(label, 15_000);
    const same = pid() === pid0;
    const page = await pg.until(
      `!document.getElementById('config-stale') && document.getElementById('conn-dot').classList.contains('connected')`,
      20_000,
      300,
    );
    const once = pg.posts(t - 1000, '/api/bridge/restart').length === 1;
    result(
      c,
      !told.timeout && untouched && clear === true && !back.timeout && same && !page.timeout && once,
      'S2',
      `told=${ms(told)},untouched=${untouched},clear=${clear},back=${ms(back)},pid=${same ? 'same' : 'changed'},page=${ms(page)},posts=${pg.posts(t - 1000, '/api/bridge/restart').length}`,
      "wc-o2's desk.json label changed on disk: Settings names the Desks as not taken up within 5s (the State's label as it was), its banner clear of the sheet's header when scrolled back into view; Restart the bridge… > Restart sends one " +
        'POST /api/bridge/restart, the bridge is back within 15s under the same pid with the new label and nothing left to take up, and the page reconnects with the banner gone within 20s',
    );
  } catch (e) {
    failed = e;
  }
  fs.writeFileSync(file, before);
  await api(c, 'POST', '/api/bridge/restart').catch(() => {});
  if ((await applied(was ?? '', 20_000)).timeout) {
    throw env(
      `the preview did not come back on its own files after S2${failed ? ` (S2 threw: ${(failed as Error).message})` : ''}`,
    );
  }
  await pg.until(`document.getElementById('conn-dot').classList.contains('connected')`, 20_000, 300);
  if (failed) throw failed;
}

/** S3: the app saves into the preview's config.json and a Desk's own files. Settings' switch for the periodic check writes
 *  `"canary": false` into config.json and takes it out again, and its Public URL field writes `public_url`, with no
 *  restart asked for; one more launch profile added there writes its argv, and the banner names the launch profiles (all
 *  three in its General); a Desk's label saved from Settings' Desks (on the Desk on screen, wc-o2) is in its desk.json and
 *  the banner names the Desks, no Desk in config.json and no env in its desk.json; one more env variable added there is in
 *  its env.json (0600) and named in the sheet, its value nowhere on the page. Every other key is as it was. The files are
 *  put back as they were (the bridge never took the label up). */
export async function s3(c: Ctx) {
  const { pg } = c;
  if (!c.preview) throw env("no preview record: S3 saves into the preview's config.json");
  const file = path.join(previewDir(c.preview.port), 'config', 'config.json');
  const before = fs.readFileSync(file, 'utf8');
  const cfg = (): any => JSON.parse(fs.readFileSync(file, 'utf8'));
  const deskFile = path.join(deskDir(c.preview.port, 'wc-o2'), 'desk.json');
  const deskBefore = fs.readFileSync(deskFile, 'utf8');
  const desk = (): any => JSON.parse(fs.readFileSync(deskFile, 'utf8'));
  const envFile = path.join(deskDir(c.preview.port, 'wc-o2'), 'env.json');
  const envBefore = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : null;
  const envs = (): any => {
    try {
      return JSON.parse(fs.readFileSync(envFile, 'utf8'));
    } catch {
      return {};
    }
  };
  const label = `wc-s3-${Date.now() % 100000}`;
  const sw = `document.getElementById('config-canary')`;
  try {
    await pg.goto(BASE);
    await pg.goto('#/settings');
    await settingsGeneral(pg);
    const shown = await pg.until(
      `${sw}?.checked === true && !${sw}.disabled && !document.getElementById('config-stale')`,
      5000,
    );
    const t = Date.now();
    await pg.tapEl(sw);
    const off = await waitFn(() => cfg().canary === false, 3000, 100);
    const grep = /"canary"\s*:\s*false/.test(fs.readFileSync(file, 'utf8')); // as scripts/claude-canary.sh looks for it
    const quiet = await pg.until(
      `${sw}?.checked === false && !${sw}.disabled && !document.getElementById('config-stale')`,
      3000,
    ); // read by the script, not the bridge
    await pg.tapEl(sw);
    const on = await waitFn(() => !('canary' in cfg()), 3000, 100);
    await pg.until(`${sw}?.checked === true && !${sw}.disabled`, 3000);
    // the public URL, from the field under its row: in the file as typed, and nothing to restart for
    const typeInto = (el: string, text: string) =>
      pg.ev(`(() => { const i = ${el};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${js(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const url = `https://${label}.example.ts.net`;
    await pg.tapEl(`document.getElementById('btn-public-url')`);
    await pg.until(`!!document.querySelector('#public-url-editor [data-field=public-url]')`, 3000);
    await typeInto(`document.querySelector('#public-url-editor [data-field=public-url]')`, url);
    await pg.tapEl(`document.querySelector('#public-url-editor [data-action=public-url-save]')`);
    const pub = await waitFn(() => cfg().public_url === url, 3000, 100);
    const pubShown = await pg.until(
      `document.getElementById('config-public-url')?.textContent === ${js(url)} && !document.getElementById('public-url-editor')
      && !document.getElementById('config-stale')`,
      3000,
    );
    // one more launch profile, one argument per line: in the file as typed, and its banner names what waits for a restart
    const profile = `document.querySelector('[data-profile-new]')`;
    await pg.tapEl(`document.querySelector('[data-action=profile-add]')`);
    await pg.until(`!!${profile}?.querySelector('[data-field=profile-argv]')`, 3000);
    await typeInto(`${profile}.querySelector('[data-field=profile-name]')`, label);
    await pg.ev(`(() => { const i = ${profile}.querySelector('[data-field=profile-argv]');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(i, 'claude\\n--model\\nhaiku'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await pg.tapEl(`${profile}.querySelector('[data-action=profile-save]')`);
    const prof = await waitFn(
      () => js(cfg().launch_profiles?.[label]?.argv) === js(['claude', '--model', 'haiku']),
      3000,
      100,
    );
    const profShown = await pg.until(
      `document.querySelector('[data-profile=${js(label)}] .settings-row-value')?.textContent === 'claude --model haiku' && !${profile}
      && document.getElementById('config-stale')?.textContent.includes('the launch profiles')`,
      5000,
    );
    // wc-o2's label, from Settings' Desks: on the Desk on screen (BASE's)
    await pg.tapEl(`document.querySelector('#screen-settings [data-part=desks]')`);
    const ed = `document.querySelector('#screen-settings [data-desk-editor="wc-o2"]')`;
    const editor = await pg.until(
      `!!${ed}?.querySelector('[data-field=label]') && ${ed}.querySelector('[data-action=desk-save]').disabled === false`,
      3000,
    );
    await typeInto(`${ed}.querySelector('[data-field=label]')`, label);
    // and its repositories, one per line, saved with it (the picker reads them as they are: no restart for them)
    await pg.ev(`(() => { const i = ${ed}.querySelector('[data-field=repos]');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(i, '/srv/${label}\\n~/src/${label}'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await pg.ev(`${ed}.querySelector('[data-action=desk-save]').scrollIntoView({ block: 'center' })`);
    await pg.tapEl(`${ed}.querySelector('[data-action=desk-save]')`);
    const saved = await waitFn(
      () => {
        const o = desk();
        return o.label === label && js(o.repos) === js([`/srv/${label}`, `~/src/${label}`]);
      },
      3000,
      100,
    );
    // read again: its fields are the file's, it says so, and its banner (Settings' own) names what waits for a restart
    const told = await pg.until(
      `${ed}?.querySelector('[data-field=label]').value === ${js(label)} && !!${ed}.querySelector('[data-field=saved]')
      && document.querySelector('#screen-settings #config-stale')?.textContent.includes('the Desks')`,
      5000,
    );
    // one more env variable for it: in the file, named in the sheet with its value hidden, and that value nowhere on the page
    const secret = `${label}-value`;
    await pg.tapEl(`${ed}.querySelector('[data-action=env-add]')`);
    await pg.until(`!!${ed}?.querySelector('[data-field=env-name]')`, 3000);
    await typeInto(`${ed}.querySelector('[data-field=env-name]')`, 'WC_S3');
    await typeInto(`${ed}.querySelector('[data-field=env-value]')`, secret);
    await pg.tapEl(`${ed}.querySelector('[data-action=env-set]')`);
    const env = await waitFn(() => envs().WC_S3 === secret, 3000, 100);
    const masked = await pg.until(
      `!!${ed}?.querySelector('[data-env-var="WC_S3"]') && !${ed}.querySelector('[data-env-editor]')
      && !document.documentElement.innerHTML.includes(${js(secret)})`,
      5000,
    );
    // no Desk in config.json, no env in its desk.json, its env.json 0600; nothing else of the files moved: with what was
    // set taken back out, each parses to what it was
    const now = cfg(),
      was = JSON.parse(before),
      d = desk(),
      dWas = JSON.parse(deskBefore),
      e = envs();
    const moved = !('orchestrators' in now) && !('env' in d);
    const envMode = (fs.statSync(envFile).mode & 0o777).toString(8);
    if ('public_url' in was) now.public_url = was.public_url;
    else delete now.public_url;
    if (now.launch_profiles) delete now.launch_profiles[label];
    if (now.launch_profiles && !Object.keys(now.launch_profiles).length && !was.launch_profiles)
      delete now.launch_profiles;
    d.label = dWas.label;
    delete d.repos;
    delete e.WC_S3;
    const rest =
      js(now) === js(was) &&
      js(Object.keys(now)) === js(Object.keys(was)) &&
      js(d) === js(dWas) &&
      js(e) === js(envBefore === null ? {} : JSON.parse(envBefore));
    const patches = pg.reqs.filter(
      (q) => q.t >= t - 1000 && q.method === 'PATCH' && new URL(q.url).pathname === '/api/config',
    ).length;
    result(
      c,
      !shown.timeout &&
        !off.timeout &&
        grep &&
        !quiet.timeout &&
        !on.timeout &&
        !pub.timeout &&
        !pubShown.timeout &&
        !prof.timeout &&
        !profShown.timeout &&
        !editor.timeout &&
        !saved.timeout &&
        !told.timeout &&
        !env.timeout &&
        !masked.timeout &&
        moved &&
        envMode === '600' &&
        rest &&
        patches === 6,
      'S3',
      `shown=${ms(shown)},off=${ms(off)},grep=${grep},quiet=${ms(quiet)},on=${ms(on)},pub=${ms(pub)},pubShown=${ms(pubShown)},prof=${ms(prof)},profShown=${ms(profShown)},` +
        `editor=${ms(editor)},saved=${ms(saved)},told=${ms(told)},env=${ms(env)},masked=${ms(masked)},moved=${moved},envMode=${envMode},rest=${rest},patches=${patches}`,
      'Settings\' periodic-check switch writes "canary": false into config.json within 3s (as the script greps it) with no restart asked, and takes the key out again; its Public URL > Edit > ' +
        'an address > Save writes public_url within 3s and shows it, no restart asked (all three in its General); Launch profiles > Add a profile > a name and a command a line per argument > Add writes its argv ' +
        'within 3s, shows it and the banner names the launch profiles within 5s; Desks (on wc-o2, the Desk on screen) > a label and two repositories > Save writes them within 3s, it shows as saved and ' +
        'the banner names the Desks within 5s, no Desk in config.json and no env in its desk.json; Add a variable > a name and a value > Add writes it into its env.json (0600) within 3s, ' +
        "the sheet names it and the value is nowhere on the page within 5s; the files' other keys and their order as they were; 6 PATCH /api/config",
    );
  } finally {
    await pg.ev(`document.getElementById('btn-settings-close')?.click()`);
    fs.writeFileSync(file, before);
    fs.writeFileSync(deskFile, deskBefore);
    if (envBefore === null) fs.rmSync(envFile, { force: true });
    else fs.writeFileSync(envFile, envBefore);
  }
}

/** S4: one more Desk, from a phone: "+" stands after the Desks on the rail of its drawer of Desks (its topbar's square) and
 *  opens Settings on the form for it (a name to give; nothing is saved here), and a Desk that has never run says what a
 *  Desk is over its Start. */
export async function s4(c: Ctx) {
  const { pg } = c;
  await pg.goto(BASE);
  const what = await pg.until(
    `document.querySelector('#screen-desk-stopped #desk-what')?.textContent.startsWith('A Desk is an orchestrator')
    && !!document.getElementById('btn-desk-start')`,
    3000,
  );
  const plus = `document.querySelector('[data-desk-drawer] #btn-desk-add')`;
  const t = Date.now();
  try {
    await pg.tapEl(DESKS_BTN);
    await pg.until(`!!${plus}`, 3000);
    await sleep(400); // its slide-in
    const last =
      await pg.ev(`${plus}?.previousElementSibling === [...document.querySelectorAll('[data-desk-drawer] #desk-rail a.sidebar-desk')].at(-1)
      && ${plus}.getAttribute('aria-label') === 'Add a Desk'`);
    await pg.tapEl(plus);
    const sheet = await pg.until(
      `location.hash === '#/settings' && !!document.querySelector('#screen-settings [data-settings-desk="+"][aria-current]')
      && !!document.querySelector('#screen-settings [data-desk-editor=""] [data-field=name]')`,
      3000,
    );
    await pg.tapEl(`document.getElementById('btn-settings-close')`);
    const closed = await pg.until(
      `!document.getElementById('screen-settings') && !!document.getElementById('screen-desk-stopped')`,
      3000,
    );
    const patches = pg.reqs.filter((q) => q.t >= t && q.method === 'PATCH').length; // from the tap on (S3's saves end right before)
    result(
      c,
      !what.timeout && last === true && !sheet.timeout && !closed.timeout && patches === 0,
      'S4',
      `what=${ms(what)},last=${last},sheet=${ms(sheet)},closed=${ms(closed)},patches=${patches}`,
      "wc-o2's Desk, never run, says what a Desk is over its Start within 3s; on the rail of its drawer of Desks, + (Add a Desk) comes after the last Desk; a tap opens Settings on the form for one more, its name field, within 3s, " +
        '✕ closes it back to the Desk within 3s; nothing is saved',
    );
  } finally {
    await pg.ev(`document.getElementById('btn-settings-close')?.click()`);
    await pg.goto(BASE);
  }
}

/** S5: a Desk's schedules, from Settings' Desks (wc-o2's, the Desk on screen, which never runs): + Add a schedule, a time and an
 *  instruction, Add writes it into its desk.json's `schedules`; Run now is off (its Desk isn't running); the list's switch
 *  turns it off in the file; Delete… takes it out. The file is put back as it was. */
export async function s5(c: Ctx) {
  const { pg } = c;
  if (!c.preview) throw env("no preview record: S5 saves into wc-o2's desk.json");
  const file = path.join(deskDir(c.preview.port, 'wc-o2'), 'desk.json');
  const before = fs.readFileSync(file, 'utf8');
  const mine = (): any[] | undefined => JSON.parse(fs.readFileSync(file, 'utf8')).schedules;
  const prompt = `wc-s5 ${Date.now() % 100000}: say hello`;
  const sheet = `document.querySelector('.schedules-sheet')`;
  const ed = `${sheet}?.querySelector('[data-schedule-editor]')`;
  const set = (el: string, text: string, proto = 'HTMLInputElement') =>
    pg.ev(`(() => { const i = ${el};
    Object.getOwnPropertyDescriptor(${proto}.prototype, 'value').set.call(i, ${js(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const t = Date.now();
  try {
    await pg.goto(BASE);
    await pg.goto('#/settings'); // on the Desk on screen
    const open = `document.querySelector('#screen-settings [data-action=schedules]')`;
    await pg.until(`!!${open}`, 5000);
    await pg.tapEl(open);
    const listed = await pg.until(
      `!!${sheet}?.querySelector('[data-action=schedule-add]') && !${sheet}.querySelector('[data-action=schedule-add]').disabled`,
      3000,
    );
    await pg.tapEl(`${sheet}.querySelector('[data-action=schedule-add]')`);
    await pg.until(`!!${ed}?.querySelector('[data-field=at]')`, 3000);
    await set(`${ed}.querySelector('[data-field=at]')`, '07:30');
    await set(`${ed}.querySelector('[data-field=prompt]')`, prompt, 'HTMLTextAreaElement');
    // Wake the Desk: only when a check finds something new (its command, a new line by default), and the example says so
    await pg.ev(`${ed}.querySelector('[data-field=trigger] input[value=check]').scrollIntoView({ block: 'center' })`);
    await pg.tapEl(`${ed}.querySelector('[data-field=trigger] input[value=check]')`);
    await pg.until(`!${ed}?.querySelector('[data-field=check]')?.classList.contains('hidden')`, 3000);
    await set(`${ed}.querySelector('[data-field=command]')`, 'true', 'HTMLTextAreaElement');
    const example = await pg.until(
      `/at 07:30: its check found 2 new lines\\n[^]*'s instruction for it: wc-s5 /.test(${ed}?.querySelector('[data-field=example]')?.textContent ?? '')`,
      3000,
    );
    await pg.ev(`${ed}.querySelector('[data-action=schedule-save]').scrollIntoView({ block: 'center' })`);
    await pg.tapEl(`${ed}.querySelector('[data-action=schedule-save]')`);
    const added = await waitFn(
      () => {
        const s = mine()?.[0];
        return (
          s?.at === '07:30' &&
          s.prompt === prompt &&
          s.command === 'true' &&
          s.wake_on === 'new_lines' &&
          !('enabled' in s)
        );
      },
      3000,
      100,
    );
    const id = mine()?.[0]?.id ?? '';
    // read again: an existing one now, saved; Run now off while its Desk doesn't run
    const told = await pg.until(
      `!!${ed}?.querySelector('[data-field=saved]') && ${ed}.querySelector('[data-action=schedule-run]')?.disabled === true
      && ${ed}.querySelector('[data-field=run-why]')?.textContent === 'Its Desk isn’t running'`,
      5000,
    );
    await pg.tapEl(`${ed}.querySelector('[data-action=schedule-back]')`);
    const row = `${sheet}?.querySelector('[data-schedule="${id}"]')`;
    const shown = await pg.until(
      `${row}?.querySelector('[data-field=when]')?.textContent === '07:30 · every day' && ${row}.querySelector('input[type=checkbox]').checked`,
      3000,
    );
    await pg.tapEl(`${row}.querySelector('input[type=checkbox]')`);
    const off = await waitFn(() => mine()?.[0]?.enabled === false, 3000, 100);
    const offShown = await pg.until(
      `${row}?.querySelector('[data-field=status]')?.textContent === 'Off' && !${row}.querySelector('input[type=checkbox]').disabled`,
      3000,
    );
    await pg.tapEl(`${row}.querySelector('[data-action=schedule-open]')`);
    await pg.until(`!!${ed}?.querySelector('[data-action=schedule-delete]')`, 3000);
    await pg.ev(`${ed}.querySelector('[data-action=schedule-delete]').scrollIntoView({ block: 'center' })`);
    await pg.tapEl(`${ed}.querySelector('[data-action=schedule-delete]')`);
    await pg.until(`!!document.getElementById('cf-ok')`, 3000);
    await pg.tapEl(`document.getElementById('cf-ok')`);
    const gone = await waitFn(() => !mine()?.length, 3000, 100);
    const empty = await pg.until(`!!${sheet}?.querySelector('[data-field=none]')`, 3000);
    const patches = pg.reqs.filter(
      (q) => q.t >= t && q.method === 'PATCH' && new URL(q.url).pathname === '/api/config',
    ).length;
    result(
      c,
      !listed.timeout &&
        !example.timeout &&
        !added.timeout &&
        !told.timeout &&
        !shown.timeout &&
        !off.timeout &&
        !offShown.timeout &&
        !gone.timeout &&
        !empty.timeout &&
        patches === 3,
      'S5',
      `listed=${ms(listed)},example=${ms(example)},added=${ms(added)},told=${ms(told)},shown=${ms(shown)},off=${ms(off)},offShown=${ms(offShown)},gone=${ms(gone)},empty=${ms(empty)},patches=${patches}`,
      'Settings (on wc-o2) > Schedules lists its schedules within 3s; + Add a schedule > 07:30, an instruction, Only when a check finds something new (its example: found 2 new lines, the instruction, within 3s) and a command > Add writes them (wake_on new_lines) into its desk.json within 3s, and the sheet says it was saved, ' +
        "Run now off (its Desk isn't running) within 5s; the list shows it (07:30 · every day, on) within 3s; its switch writes enabled: false within 3s and the row says Off; " +
        'Delete… > Delete takes it out of the file within 3s and the list is empty; 3 PATCH /api/config',
    );
  } finally {
    await pg.ev(
      `document.getElementById('cf-cancel')?.click(); document.getElementById('btn-schedules-close')?.click()`,
    );
    await pg.ev(`document.getElementById('btn-settings-close')?.click()`);
    fs.writeFileSync(file, before);
  }
}
