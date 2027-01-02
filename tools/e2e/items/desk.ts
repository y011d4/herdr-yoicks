import fs from 'node:fs';
import path from 'node:path';
import { mobile } from '../cdp.ts';
import { allPanes, api, type Ctx, newTab, paneOf, reportLess, result, screen } from '../fixtures.ts';
import { guard, herdr, mutate, save } from '../herdr.ts';
import {
  BASE,
  DESKS_BTN,
  DRAWER_LIST,
  deskDrawer,
  drawerRow,
  expectedCards,
  loadApp,
  openAgents,
  rowItem,
} from '../probes.ts';
import { E2E_ROOT, enc, env, js, ms, sleep, WORK, waitFn } from '../util.ts';
import { CHAT, compose, hlDesk, hlUp, key } from './headless.ts';

export async function p7(c: Ctx) {
  const { pg } = c;
  const less = c.rec.names.less;
  await deskDrawer(c, less);
  const r = await deskRows(c, 'wc-o2');
  await pg.tapEl(drawerRow(less));
  const nav = await pg.until(`location.hash === ${js(`#/pane/${enc(less)}`)}`, 2000);
  result(
    c,
    r.ok && !nav.timeout,
    'P7',
    `rows(dom/state)=${r.s},open=${ms(nav)}`,
    `${BASE}'s drawer of Desks: one .agent-row in its column per agent of its account in /api/state; a tap on wc-less's opens #/pane/<it> within 2s`,
  );

  // a keyboard's way to what a long press opens: the button after the row, out of sight until Tab is on it
  await deskDrawer(c, less);
  const row = drawerRow(less);
  const button = `${row}.nextElementSibling.querySelector('[data-action=agent-actions]')`;
  const size = `(() => { const b = ${button}.getBoundingClientRect(); return Math.round(b.width) + 'x' + Math.round(b.height); })()`;
  const hidden = await pg.ev(size);
  await pg.ev(`${row}.focus(), 1`);
  await key(c, 'Tab', 'Tab', 9);
  const on = await pg.ev(`document.activeElement === ${button}`);
  const shown = await pg.ev(size);
  const sheet = `document.querySelector('[data-agent-sheet=${js(less)}]')`;
  await key(c, 'Enter', 'Enter', 13);
  const up = await pg.until(`${sheet}?.contains(document.activeElement)`, 2000);
  const items: string[] = await pg.ev(
    `[...(${sheet}?.querySelectorAll('[data-action]') ?? [])].map((e) => e.dataset.action)`,
  );
  await key(c, 'Escape', 'Escape', 27);
  const back = await pg.until(
    `!${sheet} && document.activeElement === ${row} && !!document.querySelector('[data-desk-drawer]')`,
    2000,
  );
  await key(c, 'Enter', 'Enter', 13);
  const open = await pg.until(`location.hash === ${js(`#/pane/${enc(less)}`)}`, 2000);
  result(
    c,
    hidden === '1x1' &&
      on &&
      parseInt(shown.split('x')[1], 10) >= 24 &&
      !up.timeout &&
      js(items) === js(['show', 'stop', 'sheet-cancel']) &&
      !back.timeout &&
      !open.timeout,
    'P7.keys',
    `hidden=${hidden},tab=${on}:${shown},sheet=${ms(up)}:${items.join('+')},escape=${ms(back)},enter=${ms(open)}`,
    "in that drawer, Tab from wc-less's row goes to its button, 1x1 until then and at least 24px tall once on it; Enter opens the row's sheet (Open, Stop agent…, Cancel: a stopped Desk's) within 2s, " +
      'the focus in it; Escape closes it alone, the focus on the row, and Enter there opens #/pane/<it>, within 2s each',
  );
}

/** Desk `name`'s rows in its open drawer of Desks (its column's, not Other's) = /api/state's agents of its account, within 5s. */
async function deskRows(c: Ctx, name: string): Promise<{ ok: boolean; s: string }> {
  let last = '';
  const r = await waitFn(
    async () => {
      const dom = await c.pg.ev(
        `document.querySelectorAll('[data-desk-drawer] :is([data-panel=needs], [data-panel=agents]) .agent-row').length`,
      );
      const want = expectedCards(await api(c, 'GET', '/api/state'), name);
      last = `${dom}/${want}`;
      return dom === want;
    },
    5000,
    300,
  );
  return { ok: !r.timeout, s: last };
}

/** The stopped Desk of `name` (Start) within `wait`. */
async function stoppedDesk(c: Ctx, name: string, wait: number): Promise<{ ok: boolean; s: string }> {
  const r = await c.pg.until(
    `location.hash === ${js(`#/desk/${enc(name)}`)} && !!document.querySelector('#screen-desk-stopped #btn-desk-start')`,
    wait,
  );
  return { ok: !r.timeout, s: ms(r) };
}

export async function p8(c: Ctx) {
  const { pg } = c;
  const st = await api(c, 'GET', '/api/state');
  const running = st.orchestrators.filter((o: any) => o.paneId).map((o: any) => o.name);
  if (running.length) {
    result(c, true, 'P8', `n/a(running:${running.join('+')})`, 'needs no orchestrator running (/api/state)');
    return;
  }
  const first = st.orchestrators[0].name; // no Desk used last on this phone (cleared below): the first configured
  await pg.ev(`localStorage.removeItem('herdr_home')`);
  // a fresh document's history.length already counts its own entry: a replace keeps it, a push adds one
  const { identifier } = await pg.S('Page.addScriptToEvaluateOnNewDocument', {
    source: 'window.__wcHist0 = history.length',
  });
  try {
    await pg.load(`${c.base}/`);
  } finally {
    await pg.S('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  }
  const root = await stoppedDesk(c, first, 3000);
  const [h1, h0] = await pg.ev(`[history.length, window.__wcHist0]`);
  // in the app: the hash assignment adds one entry, the redirect none
  const g0 = await pg.ev('history.length');
  await pg.ev(`location.hash = '#/desk'`);
  const desk = await stoppedDesk(c, first, 3000);
  const g1 = await pg.ev('history.length');
  // its agents: in its drawer of Desks (the history read before it opens: it has an entry of its own)
  const opened = !(await pg.until(`!!${DESKS_BTN}`, 3000)).timeout && (await openAgents(c));
  const rows = opened ? await deskRows(c, first) : { ok: false, s: 'no square' };
  result(
    c,
    root.ok && h1 === h0 && desk.ok && g1 === g0 + 1 && rows.ok,
    'P8',
    `/=${root.s},history=${h0}->${h1};#/desk=${desk.s},history=${g0}->${g1};agents=${rows.s}`,
    `nothing running: / and #/desk are replaced by #/desk/${first} (the first configured) within 3s, a stopped Desk with Start (history.length +0, +1 for the #/desk assignment itself); its drawer of Desks' rows = /api/state's agents of its account`,
  );
  await pg.goto(BASE);
}

/** P18: BASE's drawer of Desks (390x400), its column the phone's list of agents, under state pushes, each a rename of
 *  wc-less's tab (wc- kept), so its row changes: scrolled to 200px the column keeps its node and scrollTop, also when
 *  wc-probe's change reorders the rows; a finger down (moved 50px) holds every row until it lifts; a still tap on
 *  wc-less's row with a push arriving while the finger is down still opens it; a long press on it opens its sheet, whose
 *  first tap is taken (P18.press); a swipe on it, either way, does nothing (P18.swipe: the drawer's own is off, the screen as low as over a keyboard). */
export async function p18(c: Ctx) {
  const { pg, rec } = c;
  const less = rec.names.less;
  const tab = herdr(['pane', 'get', less]).pane.tab_id;
  const SC = DRAWER_LIST;
  const CARD = drawerRow(less);
  let n = 0;
  /** renames wc-less's tab; true once the page got the state frame carrying the new label */
  const push = async (): Promise<boolean> => {
    const label = `wc-less-${++n}`;
    pg.stateMark = js(label);
    pg.stateMarkT = 0;
    mutate(rec, tab, ['tab', 'rename', tab, label]);
    return !(await waitFn(() => pg.stateMarkT > 0, 5000, 5)).timeout;
  };
  await pg.S('Emulation.setDeviceMetricsOverride', { width: 390, height: 400, deviceScaleFactor: 3, mobile: true });
  try {
    await deskDrawer(c, less);
    // scrolled to 200px: a 1500px ::after at its end makes room however many agents herdr has (padding on it would grow
    // its box, and a spacer child would be a node React moves rows past)
    await pg.ev(`(() => { const st = document.createElement('style'); st.id = 'wc-pad';
      st.textContent = '[data-desk-drawer] #desk-panel::after { content: ""; flex: none; height: 1500px; }'; document.head.append(st);
      const s = ${SC}; s.scrollTop = 200; window.__wcSc = s; })()`);
    await sleep(300);
    const top0 = await pg.ev(`${SC}.scrollTop`);
    const p1 = await push();
    await sleep(500);
    const [top1, same] = await pg.ev(`[${SC}.scrollTop, ${SC} === window.__wcSc]`);
    result(
      c,
      top0 === 200 && p1 && Math.abs(top1 - top0) <= 1 && same,
      'P18.scroll',
      `push=${p1},scrollTop=${top0}->${top1},sameNode=${same}`,
      "scrolled to 200px, a state push keeps the drawer's column (same node) and its scrollTop (+-1px)",
    );

    // a push that reorders the rows keeps it too: wc-less first (working, wc-probe idle) and just above the top edge,
    // wc-probe under it becomes working, the newest change, and moves above it. Chrome's scroll anchoring (none in
    // Safari) would scroll the column after the row it anchored on.
    const probe = rec.names.probe;
    const PROBE = drawerRow(probe);
    const before = (a: string, b: string) =>
      `!!${a} && !!${b} && !!(${a}.compareDocumentPosition(${b}) & Node.DOCUMENT_POSITION_FOLLOWING)`;
    await reportLess(c, 'working');
    const up = await pg.until(before(CARD, PROBE), 5000);
    const top2 = await pg.ev(`(() => { const s = ${SC};
      s.scrollTop = ${CARD}.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop + 44; return s.scrollTop; })()`);
    await sleep(300);
    mutate(rec, probe, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', 'working', probe]);
    const moved = await pg.until(before(PROBE, CARD), 5000);
    await sleep(300);
    const [top3, same3] = await pg.ev(`[${SC}.scrollTop, ${SC} === window.__wcSc]`);
    await reportLess(c, 'idle');
    result(
      c,
      !up.timeout && !moved.timeout && Math.abs(top3 - top2) <= 1 && same3,
      'P18.reorder',
      `order=${!up.timeout && !moved.timeout},scrollTop=${top2}->${top3},sameNode=${same3}`,
      'wc-less first, scrolled 44px into its row: wc-probe under it reported working moves above it within 5s, and the column keeps its node and scrollTop (+-1px)',
    );

    // a finger down and moved 50px: a push changes nothing in the column until it lifts, then what it carried (the new
    // tab label) shows within 100ms, RAIL's response budget, so it reads as part of the lift; a list still held would
    // wait for the next push, minutes away on a quiet system. The app's part is ~2ms (~5ms at 4x CPU throttling); the
    // rest is the renderer waiting for a CPU, up to 51ms on CI's runner.
    const p = await pg.at(CARD);
    await pg.uncovered(CARD, p);
    await pg.ev(`(() => { const s = ${SC}; window.__wcTE = 0; window.__wcShown = 0; window.__wcLabel = ''; window.__wcMut = []; window.__wcMo?.disconnect();
      window.__wcMo = new MutationObserver((rs) => { const t = performance.now(); for (const r of rs) window.__wcMut.push(t);
        if (!window.__wcShown && window.__wcLabel && ${CARD}?.textContent.includes(window.__wcLabel)) window.__wcShown = t; });
      window.__wcMo.observe(s, { subtree: true, childList: true, characterData: true, attributes: true });
      s.addEventListener('touchend', () => { window.__wcTE = performance.now(); window.__wcDown = window.__wcMut.length; }, { once: true, passive: true }); })()`);
    await pg.touch('touchStart', [[p.x, p.y]]);
    await pg.ev('window.__wcMut = []');
    for (let i = 1; i <= 5; i++) {
      await sleep(16);
      await pg.touch('touchMove', [[p.x, p.y - 10 * i]]);
    }
    const p2 = await push();
    await pg.ev(`window.__wcLabel = ${js(`wc-less-${n}`)}`);
    await sleep(500);
    await pg.touch('touchEnd', []);
    // counted at touchend, and shown only after it: what showed while the finger was down never passes
    const lift = await pg.until(
      `window.__wcShown >= window.__wcTE && window.__wcTE && { d: Math.round(window.__wcShown - window.__wcTE) }`,
      1000,
    );
    const down = await pg.ev('window.__wcDown');
    await pg.ev('window.__wcMo.disconnect()');
    const d = lift.timeout ? null : lift.v.d;
    result(
      c,
      p2 && down === 0 && d !== null && d <= 100,
      'P18.touch',
      `push=${p2},mutationsWhileDown=${down},shownAfterLift=${d === null ? 'none' : `${d}ms`}`,
      "with a finger down (moved 50px) a push records 0 mutations in the column; its new label shows on wc-less's row within 100ms of touchend",
    );

    // a still tap on wc-less's row with a push arriving while the finger is down: what the push changed
    // shows only after touchend, and that mustn't swallow the tap's click
    const q = await pg.at(CARD);
    await pg.uncovered(CARD, q);
    await pg.touch('touchStart', [[q.x, q.y]]);
    const tDown = Date.now();
    const p3 = await push();
    await sleep(50); // the page handles the frame (CDP saw it arrive) before the touchend
    const tUp = Date.now();
    await pg.touch('touchEnd', []);
    const tapped = await pg.until(`location.hash === ${js(`#/pane/${enc(less)}`)}`, 1000);
    const whileDown = p3 && pg.stateMarkT >= tDown && pg.stateMarkT < tUp;
    result(
      c,
      whileDown && !tapped.timeout,
      'P18.tap',
      `push=${p3},pushAt=${pg.stateMarkT - tDown}ms,liftAt=${tUp - tDown}ms,open=${ms(tapped)}`,
      "a push arriving while a finger is down on wc-less's row: lifting it (a still tap) opens it (#/pane/<it>) within 1s",
    );

    // a long press (700ms still) on wc-less's row: its actions in a sheet, the agent not opened; the first tap after the
    // lift, on the sheet's Open, is taken (its drawer)
    await deskDrawer(c, less);
    const r = await pg.at(CARD);
    await pg.uncovered(CARD, r);
    await pg.touch('touchStart', [[r.x, r.y]]);
    await sleep(700);
    await pg.touch('touchEnd', []);
    const sheet = `document.querySelector('[data-agent-sheet=${js(less)}]')`;
    const sheetUp = await pg.until(
      `!!${sheet}?.querySelector('[data-action=show]') && !!${sheet}.querySelector('[data-action=stop]')`,
      2000,
    );
    const calm = (await pg.hash()) === BASE;
    let opened = { ms: 0, timeout: true };
    if (!sheetUp.timeout) {
      await pg.tapEl(`${sheet}.querySelector('[data-action=show]')`);
      opened = await pg.until(`location.hash === ${js(`#/pane/${enc(less)}`)} && !${sheet}`, 2000);
    }
    result(
      c,
      !sheetUp.timeout && calm && !opened.timeout,
      'P18.press',
      `sheet=${ms(sheetUp)},notOpened=${calm},firstTap=${ms(opened)}(${await pg.hash()})`,
      "a long press (700ms) on wc-less's row in the drawer opens its sheet (Open, Stop agent…) within 2s and not the agent; the first tap " +
        "after the lift, on the sheet's Open, opens its drawer (#/pane/<it>) within 2s, the sheet gone",
    );

    // a swipe left, then one right (140px, stamped), on wc-less's row: neither moves the row nor opens anything, and
    // a tap then opens the agent
    await deskDrawer(c, less);
    await pg.ev(`window.__wcRow = ${CARD}, 1`);
    const still: boolean[] = [];
    for (const dx of [-140, 140]) {
      const rs = await pg.at(CARD);
      await pg.uncovered(CARD, rs);
      await pg.drag(rs.x - dx / 2, rs.y, 0, 8, 16, 0, true, dx);
      await sleep(700); // a long press's time, and a fling's, which would take the tap after it
      still.push(
        await pg.ev(
          `${CARD} === window.__wcRow && !${CARD}.style.transform && !${sheet} && location.hash === ${js(BASE)}`,
        ),
      );
    }
    await pg.tapEl(CARD);
    const after = await pg.until(`location.hash === ${js(`#/pane/${enc(less)}`)}`, 1000);
    result(
      c,
      still.every(Boolean) && !after.timeout,
      'P18.swipe',
      `left=${still[0]},right=${still[1]},open=${ms(after)}`,
      "a swipe left, then one right (140px) on wc-less's row in the drawer leave it where it was, the same node, no sheet and the agent not opened 700ms after each lift; " +
        'a tap then opens it within 1s',
    );
  } finally {
    pg.stateMark = '';
    await pg.ev(`document.getElementById('wc-pad')?.remove(), 1`);
    await mobile(pg, true);
    mutate(rec, tab, ['tab', 'rename', tab, 'wc-less']);
    await pg.goto(BASE);
  }
}

/** W1: the PC's sidebar: the rail of Desks and the Desk on show's column. On a PC (1280px): #sidebar left of the topbar
 *  and #screen, --sidebar-w its width (368px); a Desk on the rail per orchestrator, in /api/state's order, and BASE's
 *  column (#desk-panel) with its agents' counts (working, done, idle) adding up to its account's agents less the blocked
 *  ones (those are under its Needs you). A click on wc-less's row in BASE's column opens its menu: its first item, Open
 *  in herdr, opens it in herdr (one POST …/focus, no drawer), and its Show here opens #/pane/<it>. W1.switch: a Desk's
 *  topbar is its header, no Desk square there (a phone's opens its drawer of Desks), and a click on another Desk on the rail opens that Desk.
 *  W1.desk: that Desk's Needs you and agent counts are on its status bar exactly while there is no sidebar (1023px: no
 *  sidebar, the counts; 1024px and 1280px: the sidebar with its column, neither on a bar), and come back with a phone's
 *  width. Down to a phone's width the sidebar goes, and #screen stays the same element. */
export async function w1(c: Ctx) {
  const { pg } = c;
  const less = c.rec.names.less;
  const click = async (sel: string) => {
    const p = await pg.at(sel);
    for (const type of ['mousePressed', 'mouseReleased'])
      await pg.S('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  };
  try {
    await mobile(pg, false);
    await loadApp(c, BASE); // a new document: a PC's pointer
    const shown = await pg.until(
      `!!document.getElementById('sidebar') && !document.querySelector('#sidebar a[href="#/agents"]')`,
      5000,
    );
    let rows = '';
    const g = await waitFn(
      async () => {
        const st = await api(c, 'GET', '/api/state');
        const orch: any[] = st.orchestrators;
        const agents = allPanes(st).filter((p) => p.agent && !orch.some((o) => o.paneId === p.paneId));
        const base = orch.find((o) => `#/desk/${enc(o.name)}` === BASE);
        const want = [
          orch.map((o) => o.name),
          agents.filter((p) => (base?.agents == null || base.agents.includes(p.paneId)) && p.agent.status !== 'blocked')
            .length,
        ];
        const dom =
          await pg.ev(`[[...document.querySelectorAll('#desk-rail a.sidebar-desk')].map((a) => a.dataset.desk),
        [...document.querySelectorAll('#desk-panel [data-panel="agents"] .status-counts [data-count]')].reduce((n, e) => n + parseInt(e.textContent, 10), 0)]`);
        rows = `${js(want)}/${js(dom)}`;
        return js(dom) === js(want);
      },
      5000,
      300,
    );
    const geo =
      await pg.ev(`(() => { const x = (id) => Math.round(document.getElementById(id).getBoundingClientRect().x);
      return { w: Math.round(document.getElementById('sidebar').getBoundingClientRect().width), topbar: x('topbar'), screen: x('screen'),
        v: getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w').trim() }; })()`);
    const screen = await pg.ev(`window.__wcScreen = document.getElementById('screen'), 1`);
    // a click on wc-less's row in the Desk's column opens its menu: Open in herdr first, then Show here, the drawer
    const card = `document.querySelector('#desk-panel .agent-row[data-pane-id=${js(less)}]')`;
    let herdr: Awaited<ReturnType<typeof waitFn>> | null = null;
    let show: Awaited<ReturnType<typeof waitFn>> | null = null;
    if (!(await pg.until(`!!${card}`, 5000)).timeout) {
      await click(card);
      const first = (
        await pg.until(`document.querySelector('[data-agent-more=${js(less)}] [role=menuitem]')?.dataset.action`, 2000)
      ).v;
      const t = Date.now();
      if (first === 'herdr') await click(rowItem(less, 'herdr'));
      herdr = await waitFn(
        async () =>
          pg.posts(t, `/api/panes/${enc(less)}/focus`).length === 1 &&
          (await pg.ev(`location.hash === ${js(BASE)} && !document.querySelector('.agent-drawer-content')`)),
        2000,
      );
      await click(card);
      await pg.until(`!!${rowItem(less, 'show')}`, 2000);
      await click(rowItem(less, 'show'));
      show = await pg.until(
        `location.hash === ${js(`#/pane/${enc(less)}`)} && !!document.querySelector('.agent-drawer-content')`,
        2000,
      );
    }
    const orch: any[] = (await api(c, 'GET', '/api/state')).orchestrators;
    const [first, second] = orch.map((o: any) => o.name as string);
    await pg.goto(`#/desk/${enc(first)}`);
    const btn = `document.querySelector('#sidebar a[data-desk=${js(second)}]')`;
    const own = await pg.until(
      `!document.querySelector('#topbar #btn-desks') && !!document.querySelector('#topbar-title .desk-state')
      && (${btn}?.getBoundingClientRect().height ?? 0) > 0`,
      5000,
    );
    let switched = own;
    if (!own.timeout) {
      await click(btn);
      switched = await pg.until(`location.hash === ${js(`#/desk/${enc(second)}`)}`, 2000);
    }
    result(
      c,
      !own.timeout && !switched.timeout,
      'W1.switch',
      `shown=${ms(own)},switched=${ms(switched)}`,
      `1280px: #/desk/<the first orchestrator>: no Desk square (#btn-desks) in #topbar, its title the Desk's state (.desk-state), and the second on the rail in #sidebar, within 5s; a click on it opens #/desk/<it> within 2s`,
    );
    // the sidebar and its Desk column there from 1024px on, and the Desk's square (its drawer of Desks) in the topbar exactly while they aren't
    const split = `(() => { const side = !!document.getElementById('sidebar'), panel = !!document.querySelector('#sidebar #desk-panel');
      return side === (innerWidth >= 1024) && panel === side
        && panel !== !!document.querySelector('#topbar #btn-desks') && !(panel && document.querySelector('#topbar [data-action="needs"]')); })()`;
    const at: string[] = [];
    let split1 = !switched.timeout;
    for (const width of [1023, 1024, 1280]) {
      await pg.S('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: false });
      const r = await pg.until(split, 2000);
      at.push(`${width}:${ms(r)}`);
      split1 &&= !r.timeout;
    }
    await mobile(pg, true);
    const gone = await pg.until(
      `!document.getElementById('sidebar') && document.getElementById('screen') === window.__wcScreen`,
      2000,
    );
    const phone = await pg.until(split, 2000);
    result(
      c,
      split1 && !phone.timeout,
      'W1.desk',
      `${at.join(',')},390:${ms(phone)}`,
      '#/desk/<the second>: at 1023px no #sidebar, its square (#btn-desks, its drawer of Desks) in #topbar; at 1024px and 1280px #sidebar with its #desk-panel, no square or Needs you in #topbar; at 390px the square again; each within 2s',
    );
    result(
      c,
      !shown.timeout &&
        !g.timeout &&
        geo.w === 368 &&
        geo.topbar === 368 &&
        geo.screen === 368 &&
        geo.v === '368px' &&
        screen === 1 &&
        !!herdr &&
        !herdr.timeout &&
        !!show &&
        !show.timeout &&
        !gone.timeout,
      'W1',
      `rail=${ms(shown)},rows=${rows}:${g.timeout ? 'mismatch' : 'ok'},width=${geo.w},topbarX=${geo.topbar},screenX=${geo.screen},--sidebar-w=${geo.v},` +
        `herdr=${herdr ? ms(herdr) : 'no card'},show=${show ? ms(show) : 'no card'},phone=${ms(gone)}`,
      '1280px: #sidebar 368px left of #topbar and #screen (--sidebar-w 368px), no link to an agents list, within 5s; a Desk on the rail per /api/state orchestrator, in order, ' +
        "BASE's column's counts = its account's agents less the blocked; a click on wc-less's row in its Desk column opens its menu, whose first item, Open in herdr, POSTs …/focus once, no drawer, and whose Show here opens #/pane/<it>, within 2s each; at 390px no #sidebar and the same #screen within 2s",
    );
  } finally {
    await mobile(pg, true);
    await loadApp(c, BASE); // a phone's document again
  }
}

/** W2: on a PC (1280px) an agent row shows no action at rest, and under the pointer its actions (Open in herdr, ⋯) in its
 *  time's and status's place: on its first line, at its right end (12px in, where a to-do item's ✓ Done and ⋯ end), the time
 *  and the status hidden meanwhile; its menu (a click on its row in BASE's Desk panel: AgentRow.tsx) stops it:
 *  Stop agent… turns the row into its confirm (no dialog), whose Keep sends nothing and puts the row back, and whose Stop
 *  sends one DELETE /api/panes/<it> and the pane goes, the Desk staying (no drawer).
 *  No Ask there: BASE is stopped, no orchestrator to ask. Its agent, wc-rowstop, is its own (cat in a shell report-agent'ed
 *  as claude: a process in its foreground, so its account is known and the Desk lists it), opened here and gone by its
 *  end: a row more during the other items would move theirs. */
export async function w2(c: Ctx) {
  const { pg } = c;
  const rowStop = await newTab(c, c.rec.workspaces[0], 'wc-rowstop');
  if ((await waitFn(() => screen(rowStop).trim(), 15_000, 300)).timeout)
    throw new Error(`no shell prompt in ${rowStop}`);
  mutate(c.rec, rowStop, ['pane', 'run', rowStop, 'cat']);
  const fg = await waitFn(
    () => {
      const pi = herdr(['pane', 'process-info', '--pane', rowStop]).process_info;
      return !!pi?.foreground_process_group_id && pi.foreground_process_group_id !== pi.shell_pid;
    },
    10_000,
    200,
  );
  if (fg.timeout) throw new Error('wc-rowstop: cat not in the foreground');
  c.rec.reported.push(rowStop);
  save(c.rec);
  mutate(c.rec, rowStop, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', 'idle', rowStop]);
  const click = async (sel: string) => {
    const p = await pg.at(sel);
    for (const type of ['mousePressed', 'mouseReleased'])
      await pg.S('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  };
  const MORE = `document.querySelector('#desk-panel [data-agent-menu=${js(rowStop)}]')`;
  const STOP = `document.querySelector('[data-agent-more=${js(rowStop)}] [data-action=stop]')`;
  const dels = (t: number) =>
    pg.reqs.filter((q) => q.t >= t && q.method === 'DELETE' && q.url.endsWith(`/api/panes/${enc(rowStop)}`)).length;
  try {
    await mobile(pg, false);
    await loadApp(c, BASE); // a new document: a PC's pointer
    const row = await pg.until(`!!${MORE}`, 5000);
    if (row.timeout) throw new Error(`no row of wc-rowstop in ${BASE}'s panel`);
    guard(c.rec, rowStop);
    // no action at rest; the pointer over the row shows them (a mouse's), on its first line at its right end, its status hidden
    const DOTS = `${MORE}.querySelector('[data-action=agent-more]')`;
    const seen = (el: string) => `!!${el}?.checkVisibility({ visibilityProperty: true })`;
    const BADGE = `${MORE}.querySelector('.status-badge')`;
    const bare = !(await pg.ev(seen(DOTS))) && (await pg.ev(seen(BADGE)));
    const over = await pg.at(MORE);
    await pg.S('Input.dispatchMouseEvent', { type: 'mouseMoved', x: over.x, y: over.y });
    const hover = await pg.until(
      `${seen(DOTS)} && !${seen(BADGE)} && (() => { const d = ${DOTS}.getBoundingClientRect(), n = ${MORE}.querySelector('.mantine-NavLink-label > span').getBoundingClientRect(),
      r = ${MORE}.getBoundingClientRect();
      return Math.abs((d.top + d.bottom) / 2 - (n.top + n.bottom) / 2) <= 2 && Math.abs(r.right - d.right - 12) <= 1; })()`,
      2000,
    );
    const t0 = Date.now();
    await click(MORE);
    const menu = await pg.until(`!!${STOP}`, 2000);
    const ask = await pg.ev(`!!document.querySelector('[data-agent-more=${js(rowStop)}] [data-action=ask]')`);
    await click(STOP);
    const ASKS = `document.querySelector('#desk-panel [data-agent-stop=${js(rowStop)}]')`;
    const confirm = await pg.until(
      `!!${ASKS}?.querySelector('[data-action=stop-keep]') && !${MORE} && !document.getElementById('cf-ok')`,
      3000,
    );
    await click(`${ASKS}.querySelector('[data-action=stop-keep]')`);
    const kept = await pg.until(`!!${MORE} && !${ASKS}`, 3000);
    await sleep(300);
    const cancelled = dels(t0);
    await click(MORE);
    await pg.until(`!!${STOP}`, 2000);
    await click(STOP);
    await pg.until(`!!${ASKS}?.querySelector('[data-action=stop-confirm]')`, 3000);
    const t1 = Date.now();
    await click(`${ASKS}.querySelector('[data-action=stop-confirm]')`);
    const del = await waitFn(async () => dels(t1) === 1, 3000, 100);
    const gone = await waitFn(async () => !(await paneOf(c, rowStop)), 5000, 200);
    const stayed = await pg.ev(`location.hash === ${js(BASE)} && !document.querySelector('.agent-drawer-content')`);
    result(
      c,
      bare &&
        !hover.timeout &&
        !menu.timeout &&
        !ask &&
        !confirm.timeout &&
        !kept.timeout &&
        cancelled === 0 &&
        !del.timeout &&
        !gone.timeout &&
        stayed,
      'W2',
      `bare=${bare},hover=${ms(hover)},menu=${ms(menu)},ask=${ask},confirm=${ms(confirm)},kept=${ms(kept)},cancelDeletes=${cancelled},delete=${ms(del)},paneGone=${ms(gone)},stayed=${stayed}`,
      `1280px: wc-rowstop's row in ${BASE}'s panel shows no ⋯ until the pointer is over it, its status shown; then within 2s ⋯ centred on its first line (±2px), its right end 12px in from the row's (±1px), the status hidden; it opens its menu, with Stop agent… (no Ask: a stopped Desk); that turns the row into its confirm within 3s, no dialog: Keep sends no DELETE and the row is back within 3s, Stop sends one DELETE /api/panes/<it> within 3s, /api/state drops the pane within 5s, ${BASE} stays with no drawer`,
    );
  } finally {
    await mobile(pg, true);
    await loadApp(c, BASE); // a phone's document again
  }
}

/** A blocked agent for wc-h1's Desk (W3, W4): `label`, cat in a shell under `lines` printed, run in wc-h1's Claude account (so
 *  its Desk lists it) and report-agent'ed as claude, blocked. No transcript of it: its /question says none. */
async function askPane(c: Ctx, label: string, lines: string[]): Promise<string> {
  const ask = await newTab(c, c.rec.workspaces[0], label);
  if ((await waitFn(() => screen(ask).trim(), 15_000, 300)).timeout) throw new Error(`no shell prompt in ${ask}`);
  const file = path.join(WORK, `${label}.txt`);
  const account = path.join(E2E_ROOT, 'fake-claude'); // wc-h1's CLAUDE_CONFIG_DIR (setup's preview)
  if (/['\\]/.test(file + account)) throw env(`E2E_ROOT must not contain ' or \\: ${E2E_ROOT}`);
  fs.writeFileSync(file, lines.join('\n'));
  mutate(c.rec, ask, ['pane', 'run', ask, `clear; cat '${file}'; CLAUDE_CONFIG_DIR='${account}' cat`]);
  const mark = lines.find((l) => l.includes(label))!;
  const fg = await waitFn(
    () => {
      const pi = herdr(['pane', 'process-info', '--pane', ask]).process_info;
      return (
        !!pi?.foreground_process_group_id &&
        pi.foreground_process_group_id !== pi.shell_pid &&
        screen(ask).includes(mark)
      );
    },
    10_000,
    200,
  );
  if (fg.timeout) throw new Error(`${label}: cat not in the foreground under its screen`);
  c.rec.reported.push(ask);
  save(c.rec);
  mutate(c.rec, ask, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', 'blocked', ask]);
  return ask;
}
const cardOf = (paneId: string) => `document.querySelector('#chat-log [data-question-card=${js(paneId)}]')`;

/** W3: on a PC (1280px), a blocked agent of a running Desk (wc-h1) with no notice of it in its chat and no question in a
 *  transcript, its screen a permission as Claude Code draws one: its card at the chat's end, read off its screen
 *  (questions/QuestionCard.tsx: its /question read, none, then its screen), always open: the prompt and every answer; its row's
 *  Answer… in the Desk's column brings the chat to it, marked, its first answer focused (nav.ts's answerAgent); a click on
 *  Yes sends one POST /api/panes/<it>/answer of its digit and the prompt's identity, which the bridge checks against the
 *  screen (200), and the card says what was answered; reported working, the card goes. */
export async function w3(c: Ctx) {
  const { pg } = c;
  await hlUp(c, 'wc-h1');
  const ask = await askPane(c, 'wc-ask', [
    '─'.repeat(40),
    ' Bash command',
    ' wc-ask: list the files',
    '╌'.repeat(40),
    ' ls -l',
    '╌'.repeat(40),
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. Yes, and always allow ls -l in this project',
    '   3. No',
    '',
    ' Esc to cancel · Tab to amend',
    '',
  ]);
  const CARD = cardOf(ask);
  const click = async (sel: string) => {
    const p = await pg.at(sel);
    for (const type of ['mousePressed', 'mouseReleased'])
      await pg.S('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  };
  try {
    await mobile(pg, false);
    const t0 = Date.now();
    await loadApp(c, '#/desk/wc-h1'); // a new document: a PC's pointer
    const shown = await pg.until(`!!${CARD}?.textContent.includes('Do you want to proceed?')`, 15_000);
    const labels: string[] = shown.timeout
      ? []
      : await pg.ev(`[...${CARD}.querySelectorAll('.ask-opt-label')].map((e) => e.textContent)`);
    const open = !shown.timeout && !(await pg.ev(`!!${CARD}.querySelector('[data-action=question-open]')`));
    const asked = pg.reqs.some(
      (q) => q.t >= t0 && q.method === 'GET' && q.url.endsWith(`/api/panes/${enc(ask)}/question`),
    );
    // its row in the Desk's column, the chat scrolled away from the card: Answer… brings the chat to it (its top at the chat's,
    // or the chat at its end if too short for that), marks it, and on a PC gives its first answer the focus
    const ROW = `document.querySelector('#desk-panel [data-row-prompt=${js(ask)}] [data-action=answer]')`;
    const entry = await pg.until(`!!${ROW}`, 15_000);
    await pg.ev(`document.querySelector('#chat-log').scrollTop = 0`);
    if (!entry.timeout) await click(ROW);
    const lit = await pg.until(`!!${CARD}?.hasAttribute('data-highlight')`, 3000);
    const placed: { off: number; end: number; focus: boolean } =
      await pg.ev(`(() => { const log = document.querySelector('#chat-log'), c = ${CARD};
      return { off: Math.round(c.getBoundingClientRect().top - log.getBoundingClientRect().top), end: Math.round(log.scrollHeight - log.clientHeight - log.scrollTop),
        focus: document.activeElement === c.querySelector('.ask-opt') }; })()`);
    const reached = Math.abs(placed.off) <= 2 || (placed.end <= 1 && placed.off > 0);
    guard(c.rec, ask);
    const t1 = Date.now();
    if (!shown.timeout) await click(`${CARD}.querySelector('[data-answer="1"]')`);
    const said = await pg.until(`${CARD}?.querySelector('[data-sent]')?.textContent === '✓ You answered Yes'`, 5000);
    const res = await waitFn(
      () => pg.resps.find((r) => r.t >= t1 && r.url.endsWith(`/api/panes/${enc(ask)}/answer`)),
      5000,
      50,
    );
    await sleep(500);
    const bodies = pg.posts(t1, `/api/panes/${enc(ask)}/answer`).map((q) => q.body);
    const sent =
      bodies.length === 1 &&
      bodies[0].press === '1' &&
      typeof bodies[0].prompt === 'string' &&
      bodies[0].prompt.includes('Do you want to proceed');
    const status = res.timeout ? 0 : res.v!.status;
    mutate(c.rec, ask, ['pane', 'report-agent', '--source', 'e2e', '--agent', 'claude', '--state', 'working', ask]);
    const gone = await pg.until(`!${CARD}`, 5000);
    result(
      c,
      !shown.timeout &&
        js(labels) === js(['Yes', 'Yes, and always allow ls -l in this project', 'No']) &&
        open &&
        asked &&
        !entry.timeout &&
        !lit.timeout &&
        reached &&
        placed.focus &&
        !said.timeout &&
        sent &&
        status === 200 &&
        !gone.timeout,
      'W3',
      `shown=${ms(shown)},answers=${labels.join('|')},open=${open},questionRead=${asked},row=${ms(entry)},lit=${ms(lit)},placed=${js(placed)},said=${ms(said)},posts=${js(bodies.map((b) => b.press))},status=${status},gone=${ms(gone)}`,
      `1280px: wc-ask (wc-h1's account) reported blocked on a permission, no transcript -> its card at the end of wc-h1's chat within 15s (its /question read first), open, answers Yes | Yes, and always allow… | No; its row's Answer… in the Desk's column (within 15s), the chat at its top -> the card marked within 3s, its top at the chat's (±2px; or the chat at its end, the card below its top), its first answer focused; a click on Yes -> exactly 1 POST /answer {press:'1', prompt: the prompt's identity}, 200, "✓ You answered Yes" within 5s; reported working -> the card gone within 5s`,
    );
  } finally {
    await mobile(pg, true);
    await loadApp(c, BASE); // a phone's document again
    try {
      mutate(c.rec, ask, ['pane', 'close', ask]);
    } catch (e) {
      console.log(`WARN W3: ${(e as Error).message}`);
    } // teardown retries what is left
  }
}

/** W4: on a phone (390x844), the card of a blocked agent's questions (wc-h1's account; its /question answered here with three
 *  made-up questions, CDP's Fetch: a fake agent has no transcript of its own) at the end of wc-h1's chat: its row's Answer… in
 *  the drawer of Desks closes the drawer and opens the card with its head at the chat's top, marked; Type something tapped right over the foot (stuck to the chat's bottom) opens its field under
 *  the foot, which comes up between the two, focused, and stays there as it is typed in; a finger scrolling the card down past
 *  its top, the head stays at the chat's top and the foot in view (at the chat's bottom while the card runs past it). */
export async function w4(c: Ctx) {
  const { pg } = c;
  await hlUp(c, 'wc-h1');
  const ask = await askPane(c, 'wc-ask4', ['wc-ask4 waits on its questions', '']);
  // AskUserQuestion's most (four), each said at length: the card is taller than the chat
  const opts = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      label: `Option ${i + 1}`,
      description: `What option ${i + 1} would do, said at the length a model often says it: what it changes, what it leaves as it is, and what to look at after it`,
    }));
  pg.fakes.set(`/api/panes/${enc(ask)}/question`, {
    id: 'toolu_e2e',
    questions: [
      { question: 'wc-ask4: which one first?', header: 'First', multiSelect: false, options: opts(4) },
      { question: 'wc-ask4: which ones?', header: 'Which', multiSelect: true, options: opts(3) },
      { question: 'wc-ask4: when?', header: 'When', multiSelect: false, options: opts(2) },
    ],
  });
  const CARD = cardOf(ask);
  // where the chat, the card's head and foot and `el` are on screen (top, bottom)
  const at = (el: string) =>
    pg.ev(`(() => { const r = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom)]; };
    const c = ${CARD}; return { log: r(document.querySelector('#chat-log')), head: r(c.querySelector('[data-card-head]')), foot: r(c.querySelector('[data-card-foot]')), el: r(${el}) }; })()`);
  const OWN = `${CARD}.querySelector('[data-action=question-own]')`;
  try {
    await loadApp(c, '#/desk/wc-h1');
    const shown = await pg.until(`!!${CARD}?.querySelector('[data-action=question-open]')`, 15_000);
    // from its row in the drawer of Desks, which Needs you opens on it: Answer… closes the drawer, opens the card and marks it
    const ROW = `document.querySelector('[data-desk-drawer] [data-row-prompt=${js(ask)}] [data-action=answer]')`;
    if (!shown.timeout) await pg.tapEl(`document.querySelector('#topbar [data-action="needs"]')`);
    const entry = await pg.until(`!!${ROW}`, 5000);
    if (!entry.timeout) {
      await sleep(300);
      await pg.tapEl(ROW);
    } // its slide-in: a tap lands where the row ends up
    const opened = await pg.until(`!!${CARD}?.querySelector('[data-card-head]')`, 3000);
    const lit = !opened.timeout && (await pg.ev(`!!${CARD}.hasAttribute('data-highlight')`));
    const closed = await pg.until(`!document.querySelector('[data-desk-drawer]')`, 3000);
    await sleep(300);
    const first = opened.timeout ? null : await at(`${CARD}.querySelector('.ask-opt')`);
    // Type something right over the foot (stuck to the chat's bottom), tapped where it is: its field opens under the foot
    await pg.ev(`(() => { const log = document.querySelector('#chat-log'), c = ${CARD};
      log.scrollTop += ${OWN}.getBoundingClientRect().bottom - c.querySelector('[data-card-foot]').getBoundingClientRect().top + 4; })()`);
    await sleep(300);
    const own = opened.timeout ? null : await at(OWN);
    if (own) await pg.tap(195, Math.round((own.el[0] + own.el[1]) / 2));
    const focused = await pg.until(
      `document.activeElement?.tagName === 'TEXTAREA' && !!${CARD}?.contains(document.activeElement)`,
      3000,
    );
    await sleep(500);
    const field = focused.timeout ? null : await at('document.activeElement');
    if (!focused.timeout)
      await pg.S('Input.insertText', {
        text: 'something of my own, long enough to take a second line in the field as it is typed',
      });
    await sleep(500);
    const typed = focused.timeout ? null : await at('document.activeElement');
    // then a finger scrolls it down, past its top, held still at the end (no fling)
    if (first) await pg.drag(195, 600, -160, 10, 16, 300);
    await sleep(300);
    const down = opened.timeout ? null : await at(CARD);
    const near = (a: number, b: number) => Math.abs(a - b) <= 2;
    // the head at the chat's top, the foot in view under it (at the chat's bottom, or where it sits once the card's end is in view)
    const stuck = (g: any) => !!g && near(g.head[0], g.log[0]) && g.foot[0] >= g.head[1] && g.foot[1] <= g.log[1] + 1;
    const between = (g: any) => !!g && g.el[0] >= g.head[1] - 1 && g.el[1] <= g.foot[0] + 1;
    result(
      c,
      !shown.timeout &&
        !entry.timeout &&
        !opened.timeout &&
        lit &&
        !closed.timeout &&
        !!first &&
        near(first.head[0], first.log[0]) &&
        !!down &&
        down.el[0] < down.log[0] - 100 &&
        stuck(down) &&
        !!own &&
        own.el[1] <= own.foot[0] &&
        near(own.foot[1], own.log[1]) &&
        !focused.timeout &&
        stuck(field) &&
        between(field) &&
        stuck(typed) &&
        between(typed),
      'W4',
      `shown=${ms(shown)},row=${ms(entry)},opened=${ms(opened)},lit=${lit},drawerClosed=${ms(closed)},first=${js(first)},own=${js(own)},focused=${ms(focused)},field=${js(field)},typed=${js(typed)},down=${js(down)}`,
      `390x844: wc-ask4's card (3 questions, faked) at the end of wc-h1's chat within 15s; its row's Answer… in the drawer of Desks (within 5s) -> the card open within 3s and marked, the drawer gone within 3s, the head's top at the chat's (±2px); Type something brought to just over the foot (at the chat's bottom) and tapped -> its field (under the foot) focused within 3s, between the head and the foot, the head at the chat's top, and so after typing; then a finger scrolls it down, its top >100px above the chat's: the head at the chat's top (±2px), the foot in view under it`,
    );
  } finally {
    pg.fakes.delete(`/api/panes/${enc(ask)}/question`);
    await loadApp(c, BASE);
    try {
      mutate(c.rec, ask, ['pane', 'close', ask]);
    } catch (e) {
      console.log(`WARN W4: ${(e as Error).message}`);
    } // teardown retries what is left
  }
}

/** P20: a phone's drawer of Desks on a narrow phone (320x700): its topbar's square opens it from the left, 88% of the
 *  screen wide (282px), the whole height; a Desk picked on its rail is shown under it (#/desk/<it>), the drawer staying
 *  open on that Desk's column and on its one history entry (the popstate Chrome fires at once for the fragment's
 *  navigation doesn't close it); ✕ then closes it there, and Back goes to the Desk before. P20.tabs: the row of Desks at
 *  the screen's bottom, a tap on one opens it; gone while the screen is as low as over a keyboard. P20.swipe: the drawer
 *  pulled out by a finger over the Desk and pushed back, on its history entry, never from the screen's edge or half-way. */
export async function p20(c: Ctx) {
  const { pg } = c;
  const names: string[] = (await api(c, 'GET', '/api/state')).orchestrators.map((o: any) => o.name);
  if (names.length < 2) {
    result(c, true, 'P20', `n/a(${names.length} Desk)`, 'needs two or more orchestrators configured');
    return;
  }
  const [from, to] = names;
  const DRAWER = `document.querySelector('.desk-drawer-content')`;
  const pick = `document.querySelector('[data-desk-drawer] #desk-rail a[data-desk=${js(to)}]')`;
  const on = `document.querySelector('[data-desk-drawer] #desk-rail [aria-current="page"]')?.dataset.desk`;
  let got = '',
    ok = false;
  const pulls: string[] = [];
  try {
    await pg.S('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 3, mobile: true });
    await pg.goto(`#/desk/${enc(from)}`);
    if ((await pg.until(`!!${DESKS_BTN}`, 3000)).timeout) throw new Error(`no Desk square in #/desk/${from}'s topbar`);
    // where the drawer is at rest, its entry on top or not, and the entries over the first look's
    const n = await pg.ev('history.length');
    const rest = async (): Promise<void> => {
      await sleep(500); // it slides 200ms
      pulls.push(
        await pg.ev(`(() => { const r = ${DRAWER}.getBoundingClientRect();
          return [r.right <= 0 ? 'shut' : r.left === 0 ? 'open' : 'at ' + r.left, history.state?.deskDrawer === undefined ? '' : '+', history.length - ${n}, location.hash === ${js(`#/desk/${enc(from)}`)}].join(''); })()`),
      );
    };
    for (const [x, dx] of [
      [16, 200], // from the edge, which is the phone's Back's
      [80, 60], // not far enough
      [80, 160], // out
      [240, -160], // back in
      [80, 160], // out, then Back
    ]) {
      await pg.drag(x, 300, 0, 10, 16, 60, true, dx);
      await rest();
    }
    await pg.ev('history.back()');
    await rest();
    await pg.tapEl(DESKS_BTN);
    const open = await pg.until(
      `!!document.querySelector('[data-desk-drawer]') && !!${pick} && ${on} === ${js(from)}`,
      3000,
    );
    await sleep(400); // its slide-in
    const [left, width, height, len] = await pg.ev(`(() => { const r = ${DRAWER}.getBoundingClientRect();
      return [Math.round(r.left), Math.round(r.width), Math.round(r.height), history.length]; })()`);
    await pg.tapEl(pick);
    const moved = await pg.until(`location.hash === ${js(`#/desk/${enc(to)}`)} && ${on} === ${js(to)}`, 3000);
    await sleep(400); // a close would have run by now
    const [still, len1, marked] = await pg.ev(
      `[!!document.querySelector('[data-desk-drawer]'), history.length, typeof history.state?.deskDrawer === 'number']`,
    );
    await pg.tapEl(`document.getElementById('btn-desk-drawer-close')`);
    const closed = await pg.until(
      `!document.querySelector('[data-desk-drawer]') && location.hash === ${js(`#/desk/${enc(to)}`)} && history.state?.deskDrawer === undefined`,
      3000,
    );
    await pg.ev('history.back()');
    const back = await pg.until(`location.hash === ${js(`#/desk/${enc(from)}`)}`, 3000);
    ok =
      !open.timeout &&
      left === 0 &&
      Math.abs(width - 282) <= 1 &&
      height === 700 &&
      !moved.timeout &&
      still &&
      marked &&
      len1 === len &&
      !closed.timeout &&
      !back.timeout;
    got = `open=${ms(open)},drawer=${left}+${width}x${height},moved=${ms(moved)},open=${still},entry=${marked}:${len}->${len1},closed=${ms(closed)},back=${ms(back)}`;
  } finally {
    await mobile(pg, true);
    await pg.goto(BASE);
  }
  result(
    c,
    ok,
    'P20',
    got,
    `320px: #/desk/<the first>: its topbar's square opens its drawer of Desks within 3s, from the left, 282px wide (88%), 700px tall; a tap on the second on its rail opens #/desk/<it> within 3s, ` +
      'the drawer still open on its column, on the same history entry (its mark, no new one); ✕ closes it there (no mark left) within 3s, and Back opens #/desk/<the first> within 3s',
  );
  result(
    c,
    pulls.join() === 'shut0true,shut0true,open+1true,shut1true,open+1true,shut1true',
    'P20.swipe',
    pulls.join(),
    '320px, on #/desk/<the first>: a finger going right from 16px at the left edge, then 60px from 80px, leaves the drawer of Desks shut; ' +
      '160px opens it, on one new history entry; 160px left over it shuts it, off that entry; opened so again, Back shuts it, on the same Desk (each 500ms after the lift)',
  );
  const tab = `document.querySelector('#desk-tabs [data-tab=${js(to)}]')`;
  await pg.goto(`#/desk/${enc(from)}`);
  const [bottom, tall] = await pg.ev(
    `(() => { const r = ${tab}.getBoundingClientRect(); return [r.bottom, r.height]; })()`,
  );
  await pg.tapEl(tab);
  const went = await pg.until(`location.hash === ${js(`#/desk/${enc(to)}`)} && ${tab}.ariaCurrent === 'page'`, 3000);
  await pg.S('Emulation.setDeviceMetricsOverride', { width: 390, height: 500, deviceScaleFactor: 3, mobile: true });
  const hid = await pg.until(`${tab}.offsetHeight === 0`, 3000);
  await mobile(pg, true);
  const shown = await pg.until(`${tab}.offsetHeight === 44`, 3000);
  await pg.goto(BASE);
  result(
    c,
    bottom === 844 && tall === 44 && !went.timeout && !hid.timeout && !shown.timeout,
    'P20.tabs',
    `bottom=${bottom},tall=${tall},went=${ms(went)},hid=${ms(hid)},shown=${ms(shown)}`,
    '390x844: the row of Desks ends at the bottom, 44px tall; a tap on the second opens it, marked, within 3s; at 390x500 the row is gone within 3s, and back at 844',
  );
}

/** W5: a PC's top row over a running Desk (wc-h1): its name, its state and its tools, in one line from the rail to the
 *  window's right edge, over both side columns, whose first headings start right under it; its right pane open and folded, at
 *  1280px and at 1024px, there with the Desk's column at its widest too, where the tools have the least room. */
export async function w5(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  await compose(c, 'thread wc-w5'); // a topic, for Topics ▾
  await pg.until(`${CHAT}.includes('CI is running for wc-w5.')`, 5000);
  await mobile(pg, false);
  const out: string[] = [];
  try {
    for (const [width, desk, folded, topics] of [
      [1280, '', '', '#topics-list [data-pick="wc-w5"]'],
      [1024, '', '', '#topics-list [data-pick="wc-w5"]'],
      [1024, '560', '1', '#topbar [data-action="topics"]'],
    ] as const) {
      await pg.S('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
      await pg.ev(
        `localStorage.setItem('herdr_desk_w', ${js(desk)}), localStorage.setItem('herdr_topics_folded', ${js(folded)}), 1`,
      );
      await loadApp(c, '#/desk/wc-h1');
      if ((await pg.until(`!!document.querySelector(${js(topics)})`, 5000)).timeout) throw env(`no ${topics}`);
      out.push(
        await pg.ev(`(() => { const at = (s) => [...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect());
          const [bar, name] = at('#topbar, #desk-panel > :first-child').sort((a, b) => b.x - a.x);
          const row = [name, ...${js(['.desk-state', ...(folded ? [topics] : []), '#desk-usage', '#desk-model', '#btn-desk-menu'])}.map((s) => at(s)[0])];
          return [name.right === bar.left && bar.right === innerWidth ? 'whole' : 'in parts',
            row.every((r, i) => r.width > 0 && r.top >= bar.top && r.bottom <= bar.bottom && r.right <= (row[i + 1]?.left ?? innerWidth)) ? 'one line' : JSON.stringify(row),
            ...at('#desk-needs > :first-child, #topics-list > :first-child, #topics-pane[data-folded]').map((r) => r.top - bar.bottom)].join(); })()`),
      );
    }
    result(
      c,
      out.every((o) => o === 'whole,one line,0,0'),
      'W5',
      out.join(' | '),
      "wc-h1's running Desk at 1280px, at 1024px, and at 1024px with its column at its widest and the right pane folded: its name and #topbar meet, up to the window's " +
        'right edge; the name, the state, Topics ▾ while folded and each tool inside that row, none over another; Needs you and Topics (or the strip) right under it',
    );
  } finally {
    await pg.ev(`['herdr_desk_w', 'herdr_topics_folded'].map((k) => localStorage.removeItem(k)), 1`);
    await mobile(pg, true);
    await loadApp(c, BASE); // a phone's document again
  }
}
