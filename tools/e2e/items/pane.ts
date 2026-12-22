import { mobile } from '../cdp.ts';
import { api, type Ctx, paneOf, result } from '../fixtures.ts';
import { guard, herdr, mutate } from '../herdr.ts';
import { BASE, deskDrawer, firstNum, fontJs, gapJs, loadApp, openFromRow, TERM, topLineJs } from '../probes.ts';
import { enc, env, js, ms, sleep, waitFn } from '../util.ts';

export async function p10(c: Ctx) {
  const { pg, rec } = c;
  const { shell, less } = rec.names;
  // ── wc-shell: local scrollback ──
  await pg.goto(`#/pane/${enc(shell)}`);
  await pg.until(
    `document.getElementById('term-live')?.textContent.includes('wc-A') && document.getElementById('term-history')?.textContent.length > 0`,
    8000,
  );
  await sleep(1000);
  const g0 = await pg.ev(gapJs);
  result(c, g0 <= 1, 'P10.open', `gap=${g0}px`, 'a pane opens at the bottom (gap <= 1px)');
  const { x, y } = await pg.at(TERM);

  const mark = `wc-A-live-${Date.now() % 100000}`;
  await pg.touch('touchStart', [[x, y]]);
  const before = await pg.ev(`document.getElementById('term-live').innerHTML`);
  const t0 = Date.now();
  mutate(rec, shell, ['pane', 'run', shell, `echo ${mark}`]);
  const pushed = await waitFn(
    () => pg.wsRecv.some((f) => f.t >= t0 && f.msg.paneId === shell && f.payload.includes(mark)),
    3000,
  );
  await sleep(300);
  const held = (await pg.ev(`document.getElementById('term-live').innerHTML`)) === before;
  await pg.touch('touchEnd', []);
  const after = await pg.until(`document.getElementById('term-live').textContent.includes(${js(mark)})`, 1000);
  result(
    c,
    !pushed.timeout && held && !after.timeout,
    'P10.live-defer',
    `push=${!pushed.timeout},unchangedWhileDown=${held},afterLift=${after.timeout ? 'timeout' : `${after.ms}ms`}`,
    '#term-live keeps still while a finger is down; changes within 1s of lifting',
  );

  await sleep(600);
  const n0 = await pg.ev(topLineJs);
  await pg.drag(x, y - 150, 300, 15, 16, 150);
  await sleep(800);
  const n1 = await pg.ev(topLineJs);
  result(
    c,
    n0 != null && n1 != null && n0 - n1 >= 10,
    'P10.swipe',
    `top=${n0}->${n1}`,
    'a 300px downward drag shows lines >= 10 older',
  );

  const first = firstNum(
    (await api(c, 'GET', `/api/panes/${enc(shell)}/read?source=recent&lines=1000&format=text`)).text,
  );
  await pg.ev(`${TERM}.scrollTop = 0`);
  const top = await waitFn(async () => {
    const n = firstNum(await pg.ev(`document.getElementById('term-history').textContent`));
    return n != null && first != null && n <= first && n >= first - 20 ? n : null;
  }, 3000);
  result(
    c,
    !top.timeout,
    'P10.history-top',
    `historyFirst=${top.v},recentFirst=${first},in=${top.ms}ms`,
    "at the top, within 3s #term-history starts at the bridge's oldest recent line (seq 1..3000 > the 1000-line recent cap, so not literally 1)",
  );

  await pg.ev(`${TERM}.scrollTop = 1e9`);
  await sleep(500);
  const fit = await pg.ev(fontJs);
  await pg.pinch(x, y, 50, 100);
  const pz = await pg.ev(fontJs);
  result(
    c,
    pz >= fit * 1.3 && pz <= 24,
    'P10.pinch',
    `font=${fit}->${pz}px`,
    'doubling the 2-finger distance grows the font >= 30%, to <= 24px',
  );

  await pg.ev(`${TERM}.scrollTop = 0`);
  await sleep(400);
  await pg.tap(x, y);
  await sleep(150);
  await pg.tap(x, y);
  await sleep(1200);
  const f2 = await pg.ev(fontJs);
  const g2 = await pg.ev(gapJs);
  result(
    c,
    Math.abs(f2 - fit) <= 0.5 && g2 <= 1,
    'P10.double-tap',
    `font=${f2}px(fit=${fit}),gap=${g2}px`,
    'two still taps 150ms apart: back to the fitted font (+-0.5px) and the bottom (<= 1px)',
  );

  await sleep(400);
  await pg.pinch(x, y, 50, 100);
  const pz2 = await pg.ev(fontJs);
  await pg.tap(x, y, 15);
  await sleep(150);
  await pg.tap(x, y, 15);
  await sleep(1200);
  const f3 = await pg.ev(fontJs);
  result(
    c,
    Math.abs(f3 - pz2) <= 0.5 && Math.abs(f3 - fit) > 0.5,
    'P10.moved-tap',
    `font=${pz2}->${f3}px(fit=${fit})`,
    'two taps that moved 15px keep the pinched font',
  );
  await sleep(400);
  await pg.tap(x, y);
  await sleep(150);
  await pg.tap(x, y);

  // ── wc-less: app scroll (SGR wheel forwarding) ──
  await pg.goto(`#/pane/${enc(less)}`);
  await pg.until(`document.getElementById('term-live')?.textContent.includes('wc-B')`, 8000);
  await sleep(1000);
  guard(rec, less); // the gestures below make the page POST to wc-less (each request is guarded too)
  const scroll = `/api/panes/${enc(less)}/scroll`;
  const ta = Date.now();
  await pg.drag(x, y - 120, 240, 12, 30, 200);
  await sleep(700);
  const bodies = pg.posts(ta, scroll).map((q) => q.body);
  const up = bodies.filter((b) => b.direction === 'up').reduce((s, b) => s + b.steps, 0);
  const down = bodies.filter((b) => b.direction !== 'up').length;
  result(
    c,
    up >= 15 && down === 0,
    'P10.app-swipe',
    `posts=${bodies.length},upSteps=${up},other=${down}`,
    "a 240px downward drag POSTs /scroll direction 'up', steps summing >= 15",
  );

  await sleep(1500);
  // a fast flick, by the events' own times (stamped): 20px each 8ms, the lift as the last move ends. terminal.ts flings
  // off the velocity it reads from them (>= 0.4px/ms, lift within 100ms); stamped by Chrome as it delivered them, the moves
  // came 12-50ms apart and the velocity sat at 0.48-0.52, missing under a CPU's load (0.32 at 2x throttling)
  const tEnd = await pg.drag(x, y - 80, 160, 8, 8, 0, true);
  await sleep(1500);
  const late = pg.posts(tEnd + 120, scroll).length;
  result(
    c,
    late >= 1,
    'P10.app-fling',
    `postsAfterLift=${late}`,
    'a fling keeps POSTing /scroll after the finger lifts (>= 1)',
  );

  await sleep(2500);
  await mobile(pg, false); // a PC: at the phone's 3x scale Chrome scales the wheel delta
  const w = await pg.at(TERM);
  const tw = Date.now();
  await pg.S('Input.dispatchMouseEvent', { type: 'mouseWheel', x: w.x, y: w.y, deltaX: 0, deltaY: 90 });
  await sleep(600);
  await mobile(pg, true);
  const wb = pg.posts(tw, scroll).map((q) => q.body);
  result(
    c,
    wb.length === 1 && wb[0].direction === 'down' && wb[0].steps === 3,
    'P10.app-wheel',
    `posts=${js(wb)}`,
    'a PC wheel deltaY 90 POSTs exactly {down, 3}',
  );

  await sleep(1000);
  const tq = Date.now(); // before the tap: its POST, even its answer, can come before tapEl returns
  await pg.tapEl(`[...document.querySelectorAll('.qkey')].find((b) => b.textContent === '\\u2193')`);
  // the echo's two reads go out 120 and 500 ms after the key's POST /input is answered (terminal.ts echo), not after
  // the tap: under CPU load that answer alone takes a few hundred ms, so the window starts there. It ends 1s after it:
  // the page sees the answer and runs its timers later than CDP saw it, by as long as the renderer waits for a CPU (up
  // to ~60ms on CI's runner), and nothing else reads this pane's screen meanwhile (the 3s refresh reads only while the
  // WS is down, the scrollback only on a local scroll), so a window past the 500ms read counts no other read
  const answered = await waitFn(
    () => pg.resps.find((r) => r.t >= tq && r.url.includes(`/api/panes/${enc(less)}/input`)),
    3000,
    20,
  );
  const tAns = answered.v?.t ?? tq;
  await waitFn(() => Date.now() >= tAns + 1100, 2000, 20);
  const reads = pg.reqs.filter(
    (q) => q.method === 'GET' && q.t >= tAns && q.t <= tAns + 1000 && q.url.includes(`/api/panes/${enc(less)}/read`),
  ).length;
  result(
    c,
    !answered.timeout && reads >= 2,
    'P10.app-quickkey',
    `answered=${answered.timeout ? 'timeout' : `${tAns - tq}ms`},reads1s=${reads}`,
    "a quick key's POST /input answered within 3s, then >= 2 GET /read within 1s of the answer",
  );
}

/** Stale responses: wc-shell's screen read, held until wc-less is on screen, must not paint wc-less's terminal. */
export async function p14(c: Ctx) {
  const { pg } = c;
  const { shell, less } = c.rec.names;
  const read = `/api/panes/${enc(shell)}/read?`;
  await pg.goto(BASE);
  pg.hold = read;
  let held: any[] = [],
    tNav = 0,
    tRel = 0;
  try {
    await pg.ev(`location.hash = ${js(`#/pane/${enc(shell)}`)}`);
    const paused = await waitFn(() => pg.held.length > 0, 3000);
    if (paused.timeout) throw env("wc-shell's /read never sent");
    await pg.ev(`location.hash = ${js(`#/pane/${enc(less)}`)}`);
    tNav = Date.now();
    const onLess = await pg.until(`document.getElementById('term-live')?.textContent.includes('wc-B')`, 5000);
    if (onLess.timeout) throw env('wc-less never showed wc-B');
    // every node or text put into #term-live from here on: a stale paint overwritten between polls still shows
    await pg.ev(`(() => { window.__wcSawA = false; window.__wcMoA = new MutationObserver((recs) => { for (const r of recs) {
      const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
      if (!el?.closest('#term-live')) continue;
      if (r.type === 'characterData' ? r.target.data.includes('wc-A') : [...r.addedNodes].some((n) => n.textContent.includes('wc-A'))) window.__wcSawA = true;
    } }); window.__wcMoA.observe(document.getElementById('screen'), { childList: true, subtree: true, characterData: true }); return 1; })()`);
    tRel = Date.now();
    held = await pg.release();
  } finally {
    await pg.release();
  }
  const ids = held.map((p) => p.networkId);
  const answered = await waitFn(() => ids.every((id) => pg.resps.some((r) => r.id === id)), 2000);
  // 2s from the release: every look shows wc-less's screen and none of wc-shell's
  const seen = new Set<string>();
  for (const t0 = Date.now(); Date.now() - t0 < 2000; await sleep(100)) {
    const live: string = await pg.ev(`document.getElementById('term-live')?.textContent ?? ''`);
    seen.add(`${live.includes('wc-B') ? 'B' : '-'}${live.includes('wc-A') ? 'A' : '-'}`);
  }
  const sawA: boolean = await pg.ev('window.__wcMoA.disconnect(), window.__wcSawA');
  // the held read really carried wc-shell's screen (200, wc-A in it), or the stale path wasn't exercised
  const shellScreen = await Promise.all(
    ids.map(async (id) => {
      const status = pg.resps.find((r) => r.id === id)?.status;
      const body = await waitFn(
        async () => (await pg.S('Network.getResponseBody', { requestId: id })).body as string,
        2000,
      );
      return { status, wcA: !body.timeout && body.v.includes('wc-A') };
    }),
  );
  const after = answered.timeout
    ? 'none'
    : `+${Math.max(...ids.map((id) => pg.resps.find((r) => r.id === id)!.t)) - tRel}ms`;
  const real = shellScreen.length >= 1 && shellScreen.every((x) => x.status === 200 && x.wcA);
  result(
    c,
    real && tRel >= tNav && !answered.timeout && !sawA && seen.size === 1 && seen.has('B-'),
    'P14',
    `held=${held.length},releasedAfterNav=${tRel >= tNav}(+${tRel - tNav}ms),shellResponse=${after}[${shellScreen.map((x) => `${x.status}:${x.wcA ? 'wc-A' : 'no-wc-A'}`).join('+')}],` +
      `wcAEverPainted=${sawA},liveFor2s=${[...seen].join('+')}`,
    "wc-shell's /read (200, carrying wc-A) held until #/pane/<wc-less> shows wc-B, then released: through it and 2s on, #term-live never gets wc-A and keeps wc-B",
  );
}

/** P15: wc-stop opened from #/desk/wc-o1 and stopped (⋮ → Stop agent… → Stop): back to that Desk, the pane gone. */
export async function p15(c: Ctx) {
  const { pg } = c;
  const stop = c.rec.names.stop;
  const list = '#/desk/wc-o1'; // not BASE, where the checks sit: the way back is the screen it was opened over
  await pg.goto(list);
  await pg.goto(`#/pane/${enc(stop)}`);
  const menu = `document.getElementById('btn-agent-menu')`;
  await pg.until(`!!${menu}`, 5000);
  await pg.uncovered(menu, await pg.at(menu)); // its drawer in place, no toast over its header
  guard(c.rec, stop);
  await pg.tapEl(menu);
  // Mantine's menu and modal mount through a transition, a frame or so after the tap
  await pg.until(`!!document.getElementById('am-stop')`, 3000);
  await pg.tapEl(`document.getElementById('am-stop')`);
  await pg.until(`!!document.getElementById('cf-ok')`, 3000);
  const t = await pg.tapEl(`document.getElementById('cf-ok')`);
  const back = await pg.until(`location.hash === ${js(list)}`, 3000);
  const del = pg.reqs.find(
    (q) => q.t >= t - 1000 && q.method === 'DELETE' && q.url.endsWith(`/api/panes/${enc(stop)}`),
  );
  const gone = await waitFn(async () => !(await paneOf(c, stop)), 5000, 200);
  result(
    c,
    !back.timeout && !!del && !gone.timeout,
    'P15',
    `back=${ms(back)}(${await pg.hash()}),delete=${!!del},paneGone=${ms(gone)}`,
    `stopping wc-stop returns to ${list} within 3s (DELETE /api/panes/<it>), and /api/state drops the pane within 5s`,
  );
  await pg.goto(BASE);
}

/** M1: an agent's drawer over BASE (390x844), opened from its drawer of Desks: a sheet from the bottom, the Desk's top
 *  showing above it, the Desk the same node under it and back; ✕ closes it, and so does Back, without the history growing. */
export async function m1(c: Ctx) {
  const { pg, rec } = c;
  const less = rec.names.less;
  const SC = `document.getElementById('screen-desk-stopped')`;
  const SHEET = `document.querySelector('.agent-drawer-content')`;
  const pane = js(`#/pane/${enc(less)}`);
  await pg.goto(BASE);
  await pg.until(`!!${SC}`, 5000);
  await pg.ev(`window.__wcSc = ${SC}, 1`);
  const cycle = async (close: () => Promise<unknown>) => {
    await deskDrawer(c, less);
    await openFromRow(c, less);
    const open = await pg.until(`location.hash === ${pane} && !!${SHEET}`, 3000);
    await sleep(400); // its slide-in
    const [sheetTop, sheetH] = await pg.ev(
      `(() => { const r = ${SHEET}.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; })()`,
    );
    await close();
    const closed = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
    const [same, len] = await pg.ev(`[${SC} === window.__wcSc, history.length]`);
    return { open, closed, same, len, sheetTop, sheetH };
  };
  const a = await cycle(() => pg.tapEl(`document.getElementById('btn-drawer-close')`));
  const b = await cycle(() => pg.ev('history.back()')); // the phone's Back
  result(
    c,
    !a.open.timeout && !a.closed.timeout && a.sheetTop >= 40 && a.sheetTop <= 60 && a.sheetH === 844 && a.same,
    'M1.close',
    `open=${ms(a.open)},sheet=${a.sheetTop}..${a.sheetH},closed=${ms(a.closed)},sameNode=${a.same}`,
    `a tap on wc-less's row in ${BASE}'s drawer of Desks opens #/pane/<it> in a sheet from 40-60px to the bottom; ✕ closes it within 3s back to the same #screen-desk-stopped`,
  );
  result(
    c,
    !b.open.timeout && !b.closed.timeout && b.same && b.len === a.len,
    'M1.back',
    `closed=${ms(b.closed)},sameNode=${b.same},history=${a.len}->${b.len}`,
    'Back closes it too (the same Desk); opening and closing again leaves history.length as it was',
  );
}

/** M3: agents opened one after another (the user's path: a row in a Desk's drawer of Desks, then a notification's navigate, as a sidebar tap
 *  or a [yoicks] notice switches it) keep one drawer: one header, the latest's, in one history entry; one Back closes it. */
export async function m3(c: Ctx) {
  const { pg, rec } = c;
  const { less, shell } = rec.names;
  const SHEET = `document.querySelector('.agent-drawer-content')`;
  const HEADS = `document.querySelectorAll('.agent-drawer .agent-drawer-head')`;
  const to = (id: string) =>
    `navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', url: ${js(`#/pane/${enc(id)}`)} } }))`;
  await deskDrawer(c, less);
  await openFromRow(c, less);
  const open = await pg.until(`location.hash === ${js(`#/pane/${enc(less)}`)} && !!${SHEET}`, 3000);
  const len = await pg.ev('history.length');
  for (const id of [shell, less, shell, less]) {
    await pg.ev(to(id));
    await pg.until(`location.hash === ${js(`#/pane/${enc(id)}`)}`, 3000);
    await sleep(300);
  }
  const [heads, title, sheets, len1] =
    await pg.ev(`[${HEADS}.length, ${HEADS}[0]?.querySelector('.topbar-title')?.textContent ?? '',
    document.querySelectorAll('.agent-drawer-content').length, history.length]`);
  await pg.ev('history.back()');
  const closed = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
  result(
    c,
    !open.timeout && heads === 1 && sheets === 1 && len1 === len && !closed.timeout,
    'M3.switch',
    `open=${ms(open)},heads=${heads},sheets=${sheets},title=${JSON.stringify(title)},history=${len}->${len1},closed=${ms(closed)}`,
    `from wc-less's row in ${BASE}'s drawer of Desks, 4 switches (wc-shell, wc-less, …) by a notification's navigate leave one drawer with one header and history.length as it was; one Back closes it to ${BASE}`,
  );
}

/** M2: on a PC (1280x844) the drawer is in the middle of the main column (right of the sidebar), as Settings' dialog:
 *  min(1200px, that column less 32px a side) wide, 32px from the top and the bottom, its dimmed part right of the sidebar;
 *  Escape closes the ⋮ menu over it first, then the drawer; a click on the dimmed screen closes it too. */
export async function m2(c: Ctx) {
  const { pg, rec } = c;
  const less = rec.names.less;
  const SHEET = `document.querySelector('.agent-drawer-content')`;
  const MENU = `document.getElementById('btn-agent-menu')`;
  const pane = `#/pane/${enc(less)}`;
  const click = async (x: number, y: number) => {
    for (const type of ['mousePressed', 'mouseReleased'])
      await pg.S('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  };
  const esc = async () => {
    for (const type of ['keyDown', 'keyUp'])
      await pg.S('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(300);
  };
  await mobile(pg, false);
  try {
    await pg.goto(BASE);
    await pg.goto(pane);
    const open = await pg.until(`!!${SHEET} && !!${MENU}`, 3000);
    await sleep(400);
    const [left, right, top, bottom, dim, side] = await pg.ev(`(() => { const r = ${SHEET}.getBoundingClientRect();
      return [Math.round(r.left), Math.round(r.right), Math.round(r.top), Math.round(r.bottom), Math.round(document.querySelector('.agent-drawer-overlay').getBoundingClientRect().left),
        parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')) || 0]; })()`);
    const want = Math.min(1200, 1280 - side - 64);
    result(
      c,
      !open.timeout &&
        right - left === want &&
        left - side === 1280 - right &&
        top === 32 &&
        bottom === 844 - 32 &&
        dim === side,
      'M2.wide',
      `open=${ms(open)},x=${left}..${right},y=${top}..${bottom},dimFrom=${dim},--sidebar-w=${side}`,
      `from ${BASE}, #/pane/<wc-less> opens a drawer in the middle of what is right of --sidebar-w, min(1200, that less 64) wide, 32px from the top and the bottom, dimmed from --sidebar-w`,
    );
    const m = await pg.at(MENU);
    await click(m.x, m.y);
    const menu = await pg.until(`!!document.querySelector('[data-menu-dropdown]')`, 2000);
    await esc();
    // the menu closes on the key, its dropdown leaves after Mantine's exit transition (150ms; 170-190ms from the key,
    // idle or under load): waited for, not read at a fixed 300ms, which left ~110ms for the renderer's stalls. A menu
    // the Escape missed stays open, so it still fails.
    const gone = await pg.until(`!document.querySelector('[data-menu-dropdown]')`, 2000);
    const stayed = await pg.ev(`location.hash === ${js(pane)} && !!${SHEET}`);
    await esc();
    const closed = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
    result(
      c,
      !menu.timeout && !gone.timeout && stayed && !closed.timeout,
      'M2.escape',
      `menu=${ms(menu)},menuGone=${ms(gone)},drawerStayed=${stayed},closed=${ms(closed)}`,
      `with ⋮'s menu open, Escape closes the menu only (its dropdown gone within 2s); Escape again closes the drawer back to ${BASE} within 3s`,
    );
    await pg.goto(pane);
    await pg.until(`!!${SHEET}`, 3000);
    await sleep(400);
    await click(side + 16, 400);
    const outside = await pg.until(`location.hash === ${js(BASE)} && !${SHEET}`, 3000);
    result(
      c,
      !outside.timeout,
      'M2.outside',
      `closed=${ms(outside)}`,
      `a click on the dimmed screen left of it (right of the sidebar) closes it back to ${BASE} within 3s`,
    );
  } finally {
    await mobile(pg, true);
  }
}

/** P6: wc-shell's composer (what reaches the shell is a comment line). On a PC Enter sends once and Shift+Enter
 *  inserts a newline; an IME composition survives a state push (a rename of wc-shell's tab, wc- kept): the same
 *  textarea, its value kept, then committed and sent once by Enter. P6.keys: with Settings' terminal editing keys on, the
 *  browser's own Ctrl+Z undoes what Ctrl+W and Ctrl+K deleted. On a phone Enter never sends. */
export async function p6(c: Ctx) {
  const { pg, rec } = c;
  const shell = rec.names.shell;
  const tab = herdr(['pane', 'get', shell]).pane.tab_id;
  const TA = `document.getElementById('pane-input')`;
  const DESKTOP = `matchMedia('(hover: hover) and (pointer: fine)').matches`;
  const enter = async (modifiers = 0) => {
    const k = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers };
    await pg.S('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', unmodifiedText: '\r', ...k });
    await pg.S('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
  };
  /** empties the composer, then types text into it */
  const type = async (text: string) => {
    await pg.ev(`(() => { const t = ${TA}; t.value = ''; t.focus(); return 1; })()`);
    await pg.S('Input.insertText', { text });
  };
  /** the bodies of the POST /input this pane got from t on, after a second */
  const sent = async (t: number) => {
    await sleep(1000);
    return pg.posts(t, `/api/panes/${enc(shell)}/input`).map((q) => q.body);
  };
  try {
    await mobile(pg, false);
    await loadApp(c, `#/pane/${enc(shell)}`); // a new document: a PC's pointer (openPage)
    if ((await pg.until(`!!${TA}`, 5000)).timeout) throw new Error('no #pane-input');
    const desk = await pg.ev(DESKTOP);
    guard(rec, shell);
    await type('# wc-p6-enter');
    let t = Date.now();
    await enter();
    const e1 = await sent(t);
    await type('# wc-p6-shift');
    t = Date.now();
    await enter(8); // Shift
    const s1 = await sent(t);
    const nl: string = await pg.ev(`${TA}.value`);

    await type('# ');
    await pg.S('Input.imeSetComposition', { text: 'にほんご', selectionStart: 4, selectionEnd: 4 });
    const v0: string = await pg.ev(`window.__wcTa = ${TA}, ${TA}.value`);
    const label = `wc-shell-${Date.now() % 100000}`;
    pg.stateMark = js(label);
    pg.stateMarkT = 0;
    mutate(rec, tab, ['tab', 'rename', tab, label]);
    const pushed = !(await waitFn(() => pg.stateMarkT > 0, 5000, 5)).timeout;
    await sleep(300);
    const [same, v1]: [boolean, string] = await pg.ev(`[${TA} === window.__wcTa, ${TA}.value]`);
    await pg.S('Input.insertText', { text: 'にほんご' }); // commits the composition
    const v2: string = await pg.ev(`${TA}.value`);
    t = Date.now();
    await enter();
    const i1 = await sent(t);

    // a terminal's editing keys, Settings' switch on (read on each keydown): each edit undone by the browser's own Ctrl+Z
    await pg.ev(`localStorage.setItem('herdr_terminal_keys', 'true'), 1`);
    const ctrl = async (k: string) => {
      const e = {
        key: k,
        code: `Key${k.toUpperCase()}`,
        windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0),
        modifiers: 2,
      }; // Ctrl
      await pg.S('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...e });
      await pg.S('Input.dispatchKeyEvent', { type: 'keyUp', ...e });
      return pg.ev(`${TA}.value`) as Promise<string>;
    };
    await type('# wc-p6 今日は良い天気です');
    const kw = await ctrl('w');
    const kz1 = await ctrl('z');
    await ctrl('a');
    const kk = await ctrl('k');
    const kz2 = await ctrl('z');
    // one line taller than the field (at most 120px), scrolled to its end: Ctrl+A brings its start into view
    await type(`# wc-p6 ${'word '.repeat(300)}`);
    const top0: number = await pg.ev(`${TA}.scrollTop`);
    await ctrl('a');
    const top1: number = await pg.ev(`${TA}.scrollTop`);
    const keysOk =
      kw === '# wc-p6 今日は良い天気' &&
      kz1 === '# wc-p6 今日は良い天気です' &&
      kk === '' &&
      kz2 === kz1 &&
      top0 > 100 &&
      top1 < 20;
    result(
      c,
      keysOk,
      'P6.keys',
      `w=${js(kw)},z=${js(kz1)},a+k=${js(kk)},z=${js(kz2)},scrollTop=${top0}->${top1}`,
      "PC, terminal keys on: Ctrl+W deletes the word 'です', Ctrl+Z puts it back; Ctrl+A then Ctrl+K empty the line, Ctrl+Z puts it back; " +
        'on a long line scrolled to its end (scrollTop > 100), Ctrl+A scrolls its start into view (< 20)',
    );

    await mobile(pg, true);
    const touch = await pg.ev(DESKTOP);
    await type('# wc-p6-touch');
    t = Date.now();
    await enter();
    const t1 = await sent(t);
    result(
      c,
      desk &&
        js(e1) === js([{ text: '# wc-p6-enter', enter: true }]) &&
        s1.length === 0 &&
        nl === '# wc-p6-shift\n' &&
        pushed &&
        same &&
        v0 === '# にほんご' &&
        v1 === v0 &&
        v2 === v0 &&
        js(i1) === js([{ text: '# にほんご', enter: true }]) &&
        !touch &&
        t1.length === 0,
      'P6',
      `pc=${desk},enter=${js(e1)},shiftEnter=${s1.length}:${js(nl)},ime:push=${pushed},sameNode=${same},value=${js(v0)}->${js(v1)}->${js(v2)},enter=${js(i1)},` +
        `phone=${!touch},enter=${t1.length}`,
      "PC: Enter -> exactly 1 POST /input {text, enter:true}; Shift+Enter -> 0 and a '\\n'; mid-IME a state push keeps the textarea (===) and its value, " +
        'insertText commits, Enter -> exactly 1 POST {text, enter:true}; phone: Enter -> 0 POSTs',
    );
  } finally {
    pg.stateMark = '';
    await pg.ev(`localStorage.removeItem('herdr_terminal_keys'), 1`);
    await mobile(pg, true);
    mutate(rec, tab, ['tab', 'rename', tab, 'wc-shell']);
    await pg.goto(BASE);
  }
}

/** P19: wc-shell's quick keys: Esc POSTs exactly {keys:['esc']}, 1 exactly {text:'1'}. */
export async function p19(c: Ctx) {
  const { pg, rec } = c;
  const shell = rec.names.shell;
  await pg.goto(`#/pane/${enc(shell)}`);
  if ((await pg.until(`document.querySelectorAll('.qkey').length === 12`, 5000)).timeout)
    throw new Error('no 12 .qkey');
  guard(rec, shell);
  let ok = true;
  const got: string[] = [];
  for (const [label, want] of [
    ['Esc', { keys: ['esc'] }],
    ['1', { text: '1' }],
  ] as const) {
    const p = await pg.at(`[...document.querySelectorAll('.qkey')].find((b) => b.textContent === ${js(label)})`);
    const t = Date.now();
    await pg.tap(p.x, p.y);
    await sleep(1000);
    const bodies = pg.posts(t, `/api/panes/${enc(shell)}/input`).map((q) => q.body);
    ok &&= bodies.length === 1 && js(bodies[0]) === js(want);
    got.push(`${label}=${js(bodies)}`);
  }
  result(
    c,
    ok,
    'P19',
    got.join(','),
    "on wc-shell: Esc -> exactly 1 POST /input {keys:['esc']}; 1 -> exactly 1 {text:'1'}",
  );
  await pg.goto(BASE);
}
