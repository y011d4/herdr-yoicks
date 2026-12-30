import { allPanes, type Ctx } from './fixtures.ts';
import { enc, js, sleep } from './util.ts';

export const TERM = `document.getElementById('terminal-output')`;
export const gapJs = `(() => { const e = ${TERM}; return e.scrollHeight - e.scrollTop - e.clientHeight })()`;
export const fontJs = `parseFloat(getComputedStyle(${TERM}).fontSize)`;
export const firstNum = (text: string): number | null => {
  const m = text.match(/^\s*(\d+)\s*$/m);
  return m ? +m[1] : null;
};
// the first line from the top of the terminal's viewport that is a plain number (seq output)
export const topLineJs = `(() => { const el = ${TERM}; const r = el.getBoundingClientRect(); const x = r.left + parseFloat(getComputedStyle(el).paddingLeft) + 2;
  for (let y = r.top + 2; y < r.top + 200; y += 3) {
    const c = document.caretRangeFromPoint(x, y); const box = c && c.startContainer.parentElement?.closest('#term-history,#term-live');
    if (!box) continue; const pre = document.createRange(); pre.setStart(box, 0); pre.setEnd(c.startContainer, c.startOffset);
    const all = box.textContent, at = pre.toString().length; const s = all.lastIndexOf('\\n', at - 1) + 1; let e = all.indexOf('\\n', at); if (e < 0) e = all.length;
    const m = all.slice(s, e).match(/^\\s*(\\d+)\\s*$/); if (m) return +m[1]; } return null; })()`;
export const swState = (ms: number) =>
  `Promise.race([navigator.serviceWorker.ready.then((r) => r.active && r.active.state), new Promise((r) => setTimeout(() => r(null), ${ms}))])`;
export const cachesJs = `(async () => { const ks = await caches.keys(); const urls = ks.length ? (await (await caches.open(ks[0])).keys()).map((r) => r.url) : []; return { ks, urls }; })()`;
export const notifsJs = `navigator.serviceWorker.ready.then((r) => r.getNotifications()).then((ns) => ns.map((n) => n.tag))`;

/** The screen the checks start from and come back to: wc-o2's Desk, never started. Its drawer of Desks (a phone's: its
 *  topbar's square opens it, on its to-do list) lists its account's agents on its other tab: the run's (one account, as theirs). */
export const BASE = '#/desk/wc-o2';
export const DESKS_BTN = `document.getElementById('btn-desks')`;
export const AGENTS_TAB = `document.querySelector('[data-desk-drawer] [role="tab"]:last-child')`;
/** The drawer's Desk column, its scroll box, and an agent's row there (its Desk's, not Other's; a tap on it opens its
 *  menu: on a phone Open, the drawer, then Stop). */
export const DRAWER_LIST = `document.querySelector('[data-desk-drawer] #desk-panel')`;
export const drawerRow = (pane: string) =>
  `document.querySelector('[data-desk-drawer] :is([data-panel=needs], [data-panel=agents]) .agent-row[data-pane-id=${js(pane)}]')`;
/** An item of an agent row's open menu (`action`: herdr, show, ask, stop). */
export const rowItem = (pane: string, action: string) =>
  `document.querySelector('[data-agent-more=${js(pane)}] [data-action=${action}]')`;

/** The drawer of Desks opened from the topbar's square, on its agents; false: it isn't. */
export async function openAgents(c: Ctx): Promise<boolean> {
  await c.pg.tapEl(DESKS_BTN);
  if ((await c.pg.until(`!!${AGENTS_TAB}`, 5000)).timeout) return false;
  await sleep(300); // its slide-in: a tap lands where the tab ends up
  await c.pg.tapEl(AGENTS_TAB);
  return !(await c.pg.until(`${AGENTS_TAB}?.ariaSelected === 'true'`, 2000)).timeout;
}

/** BASE on screen, its drawer of Desks open (no row's menu open: goto closes one left open) with `pane`'s row in it. */
export async function deskDrawer(c: Ctx, pane: string): Promise<void> {
  await c.pg.goto(BASE);
  if ((await c.pg.until(`!!${DESKS_BTN}`, 5000)).timeout) throw new Error(`no Desk square in ${BASE}'s topbar`);
  if (!(await openAgents(c)) || (await c.pg.until(`!!${drawerRow(pane)}`, 5000)).timeout)
    throw new Error(`no row of ${pane} in ${BASE}'s drawer of Desks`);
}

/** Opens `pane` from its row in BASE's open drawer of Desks, as a phone does: a tap on the row, then its menu's Open. */
export async function openFromRow(c: Ctx, pane: string): Promise<void> {
  await c.pg.tapEl(drawerRow(pane));
  if ((await c.pg.until(`!!${rowItem(pane, 'show')}`, 3000)).timeout) throw new Error(`no menu on ${pane}'s row`);
  await c.pg.tapEl(rowItem(pane, 'show'));
}

export async function loadApp(c: Ctx, hash = BASE): Promise<void> {
  await c.pg.load(`${c.base}/?token=${enc(c.token)}${hash}`);
  await c.pg.until(`!!document.querySelector('#screen-desk-stopped, #screen-pane, #screen-settings')`, 8000);
}

export const expectedCards = (st: any, scopeName?: string): number => {
  const scope = scopeName ? (st.orchestrators.find((o: any) => o.name === scopeName)?.agents ?? null) : null;
  return allPanes(st).filter((p) => p.agent && (!scope || scope.includes(p.paneId))).length;
};
