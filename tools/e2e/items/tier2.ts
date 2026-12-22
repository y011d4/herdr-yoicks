import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { api, type Ctx, paneOf, result } from '../fixtures.ts';
import { guard, herdr, mutate } from '../herdr.ts';
import { deskDir, pinnedAccount } from '../preview.ts';
import { BASE, notifsJs } from '../probes.ts';
import { enc, env, js, ms, sleep, waitFn } from '../util.ts';
import { CHAT, compose, H_HINT, hlDesk, hlItemsSince, hlMark, hlStatus, hlTranscript, hlView } from './headless.ts';

export const ASK_PROMPT =
  'Use the AskUserQuestion tool exactly once to ask "Pick a fruit" with exactly three options: apple, banana, cherry. Do nothing else.';
const OK_PROMPT = 'Reply with exactly the word OK and nothing else.';
const NOTE_PROMPT =
  'Read the file wc-note.txt in the current directory with the Read tool, then reply with its first line only.';

/** H-T2: the real wc-h2 (haiku, no yoicks tools): a reply, a question answered, ■, a message sent while it works, Clear. */
export async function ht2(c: Ctx) {
  const { pg } = c;
  if (!(await hlView(c, 'wc-h2'))) throw env(`no wc-h2 on this preview: ${H_HINT}`);
  if (!c.preview) throw env('no preview record: H-T2 gives wc-h2 its model in its dir');
  // it answers on haiku: its dir's local settings (the bridge writes only settings.json there), read at its start
  const local = path.join(deskDir(c.preview.port, 'wc-h2'), 'orchestrator', '.claude', 'settings.local.json');
  let settings: Record<string, unknown> = {};
  try {
    settings = JSON.parse(fs.readFileSync(local, 'utf8'));
  } catch {
    /* none yet */
  }
  if (settings.model !== 'haiku') {
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, js({ ...settings, model: 'haiku' }));
    if ((await hlView(c, 'wc-h2'))?.paneId) await api(c, 'POST', '/api/orchestrators/wc-h2/stop'); // started before it: again
  }
  await hlDesk(c, 'wc-h2');
  const status = (s: string[], wait: number) =>
    waitFn(async () => s.includes((await hlStatus(c, 'wc-h2')) ?? ''), wait, 300);
  const out: string[] = [];
  let ok = true;
  const step = (name: string, pass: boolean, v: string) => {
    out.push(`${name}=${v}`);
    ok &&= pass;
  };

  // a resumed session may have said OK before: one more
  const oks = `[...document.querySelectorAll('#chat-log .chat-assistant')].filter((e) => e.textContent.trim() === 'OK').length`;
  const ok0 = await pg.ev(oks);
  await compose(c, OK_PROMPT);
  const okReply = await pg.until(`${oks} > ${ok0}`, 60_000, 300);
  const okDone = await status(['done', 'idle'], 30_000);
  step('ok', !okDone.timeout && !okReply.timeout, `${ms(okReply)}/${ms(okDone)}`);
  // only haiku from here on (the weekly quota): the session's file says which model answered
  const sid = (await hlTranscript(c, 'wc-h2')).sessionId;
  const root = path.join(pinnedAccount() || path.join(os.homedir(), '.claude'), 'projects');
  const file = fs
    .readdirSync(root)
    .map((d) => path.join(root, d, `${sid}.jsonl`))
    .find((f) => fs.existsSync(f));
  // the model of its last assistant line, this OK (other lines name the account's default model too)
  const model =
    file &&
    fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter((l) => l?.type === 'assistant')
      .at(-1)?.message?.model;
  if (!model?.includes('haiku')) throw env(`wc-h2 answered on ${model ?? 'an unknown model'}, not haiku: stopped here`);

  await compose(c, ASK_PROMPT);
  const panel = await pg.until(
    `document.querySelectorAll('#headless-prompt .ask-opt:not(.ask-extra)').length === 3`,
    60_000,
    300,
  );
  if (!panel.timeout)
    await pg.tapEl(
      `[...document.querySelectorAll('#headless-prompt .ask-opt:not(.ask-extra)')].find((b) => /cherry/.test(b.textContent))`,
    );
  const asked = await status(['done', 'idle'], 60_000);
  step(
    'ask',
    !panel.timeout && !asked.timeout && !(await hlView(c, 'wc-h2'))?.headless?.pending,
    `${ms(panel)}/${ms(asked)}`,
  );

  const LONG = 'Write the numbers from 1 to 300, one per line, and nothing else.';
  const mark = await hlMark(c, 'wc-h2');
  await compose(c, LONG);
  const busy = await status(['working'], 15_000);
  // sent while it works: queued until the turn ends (no tool call to take it in at), which ■ brings
  const mid = `wc-mid-${Date.now() % 100000}: reply with exactly the word MID and nothing else.`;
  await compose(c, mid);
  await sleep(1000);
  const still = (await hlStatus(c, 'wc-h2')) === 'working';
  const t0 = await pg.tapEl(`document.getElementById('btn-desk-interrupt')`).catch(() => 0);
  const bubble = await pg.until(
    `[...document.querySelectorAll('#chat-log .chat-user')].some((e) => e.textContent.includes(${js(mid.slice(0, 14))}))`,
    60_000,
    300,
  );
  const cut = await waitFn(
    async () =>
      (await hlItemsSince(c, 'wc-h2', mark)).some((i: any) => i.kind === 'assistant' && i.text.trim() === 'MID'),
    60_000,
    500,
  );
  step(
    'midTurn',
    !busy.timeout && still && !!t0 && !bubble.timeout && !cut.timeout,
    `${ms(busy)}/working=${still}/${ms(bubble)}/${ms(cut)}`,
  );
  await status(['done', 'idle'], 60_000);

  await pg.tapEl(`document.getElementById('btn-desk-menu')`); // its ⋮, then Clear
  await pg.until(`!!document.getElementById('hm-clear')`, 3000); // Mantine's menu opens through a transition
  await pg.tapEl(`document.getElementById('hm-clear')`);
  await pg.until(`!!document.querySelector('#modal-root #cf-ok')`, 3000); // Mantine's modal mounts through a transition
  await pg.tapEl(`document.querySelector('#modal-root #cf-ok')`);
  const cleared = await pg.until(`${CHAT} === 'No messages yet.'`, 15_000, 300);
  const fresh = (await hlTranscript(c, 'wc-h2')).sessionId;
  step('clear', !cleared.timeout && fresh !== sid, `${ms(cleared)}/${fresh === sid ? 'same-session' : 'new'}`);
  result(
    c,
    ok,
    'H-T2',
    out.join(','),
    "wc-h2 (haiku): 'OK' answered; the question answered from the panel; a message sent while it works (still working 1s later), then ■: its user bubble and the reply MID; Clear empties the chat on a new session",
  );
}

export async function sendPrompt(c: Ctx, pane: string, text: string) {
  guard(c.rec, pane);
  await api(c, 'POST', `/api/panes/${enc(pane)}/input`, { text, enter: true, clear: true });
}
const statusFrame = (c: Ctx, pane: string, to: string, t: number, ms: number) =>
  waitFn(
    () =>
      c.pg.wsRecv.some((f) => f.t >= t && f.msg.type === 'agent_status' && f.msg.paneId === pane && f.msg.to === to),
    ms,
    200,
  );

export async function p4t2(c: Ctx) {
  const { pg } = c;
  const cl = c.rec.names.claude;
  await pg.ev(`localStorage.setItem('herdr_notifications', 'true')`);
  await pg.goto(BASE);
  const other = await pg.cdp.send('Target.createTarget', { url: 'about:blank' });
  await pg.cdp.send('Target.activateTarget', { targetId: other.targetId });
  try {
    const hidden = await pg.until('document.hidden', 3000);
    if (hidden.timeout) throw env('could not hide the page');
    const t0 = Date.now();
    await sendPrompt(c, cl, OK_PROMPT);
    const w = await statusFrame(c, cl, 'working', t0, 15_000);
    const d = await statusFrame(c, cl, 'done', t0, 90_000);
    const n = await pg.until(`${notifsJs}.then((t) => t.length === 1 && t[0] === ${js(cl)})`, 10_000, 200);
    await pg.cdp.send('Target.activateTarget', { targetId: pg.targetId });
    await pg.goto(`#/pane/${enc(cl)}`);
    const z = await pg.until(`${notifsJs}.then((t) => t.length === 0)`, 2000);
    result(
      c,
      !w.timeout && !d.timeout && !n.timeout && !z.timeout,
      'P4-T2',
      `working=${ms(w)},done=${ms(d)},notif=${ms(n)},cleared=${ms(z)}`,
      'hidden page: wc-claude done -> 1 OS notification tagged with its pane id within 10s; opening the pane clears it within 2s',
    );
  } finally {
    await pg.cdp.send('Target.activateTarget', { targetId: pg.targetId });
    await pg.cdp.send('Target.closeTarget', { targetId: other.targetId }).catch(() => {});
  }
}

export async function p17t2(c: Ctx) {
  const cl = c.rec.names.claude;
  if ((await paneOf(c, cl))?.agent?.status !== 'done') {
    const t0 = Date.now();
    await sendPrompt(c, cl, OK_PROMPT);
    if ((await statusFrame(c, cl, 'done', t0, 90_000)).timeout) throw new Error('wc-claude never done');
  }
  await c.pg.goto(BASE);
  await c.pg.goto(`#/pane/${enc(cl)}`);
  const seq = (await paneOf(c, cl))?.agent?.completionSeq;
  const r = await c.pg.until(
    `JSON.parse(localStorage.getItem('herdr_seen_done') || '{}')[${js(cl)}] === ${js(seq)}`,
    3000,
  );
  result(
    c,
    seq != null && !r.timeout,
    'P17-T2',
    `completionSeq=${seq},seen=${ms(r)}`,
    'opening a done wc-claude records herdr_seen_done[pane] = its completionSeq',
  );
}

export async function p9(c: Ctx) {
  const { pg } = c;
  const cl = c.rec.names.claude;
  const t0 = Date.now();
  await sendPrompt(c, cl, ASK_PROMPT);
  const b = await statusFrame(c, cl, 'blocked', t0, 90_000);
  await pg.goto(`#/pane/${enc(cl)}`);
  const panel = await pg.until(`document.querySelectorAll('#chat-prompt .ask-opt').length >= 3`, 3000);
  // Claude Code appends its own options (type something, chat about this) after the 3 asked for
  const labels: string[] = await pg.ev(
    `[...document.querySelectorAll('#chat-prompt .ask-opt')].map((b) => (b.querySelector('.ask-opt-label') ?? b).textContent.trim())`,
  );
  const asked = ['apple', 'banana', 'cherry'].every((f, i) => (labels[i] ?? '').toLowerCase().includes(f));
  guard(c.rec, cl);
  const opt = await pg.at(`document.querySelectorAll('#chat-prompt .ask-opt')[1]`);
  const tt = Date.now();
  await pg.tap(opt.x, opt.y);
  await sleep(100);
  await pg.tap(opt.x, opt.y);
  await sleep(1500);
  const posts = pg.posts(tt, `/api/panes/${enc(cl)}/input`).map((q) => q.body);
  const unb = await waitFn(async () => (await paneOf(c, cl))?.agent?.status !== 'blocked', 10_000, 300);
  const sent = posts.map(
    (p) => `{press:${p.press},expect_prompt:${p.expect_prompt ? `${String(p.expect_prompt).length}chars` : 'none'}}`,
  );
  result(
    c,
    !b.timeout &&
      !panel.timeout &&
      asked &&
      posts.length === 1 &&
      posts[0].press === '2' &&
      !!posts[0].expect_prompt &&
      !unb.timeout,
    'P9',
    `blocked=${ms(b)},options=${labels.length}[${labels.join('|')}],posts=${sent.join('+') || 0},unblocked=${ms(unb)}`,
    "panel within 3s, options 1-3 = apple/banana/cherry (Claude adds its own after); option 2 tapped twice in 200ms -> exactly one POST {press:'2', expect_prompt}; unblocked within 10s",
  );
}

/** wc-claude's transcript, for the chat items: a fresh wc-claude has none until a turn, so one goes first (P4-T2's prompt). */
async function ensureTranscript(c: Ctx): Promise<void> {
  const cl = c.rec.names.claude;
  const has = async () => (await api(c, 'GET', `/api/panes/${enc(cl)}/transcript`)).available === true;
  if (await has()) return;
  const t0 = Date.now();
  await sendPrompt(c, cl, OK_PROMPT);
  if ((await statusFrame(c, cl, 'done', t0, 90_000)).timeout) throw new Error('wc-claude never done');
  if ((await waitFn(has, 10_000, 300)).timeout) throw new Error('wc-claude has no transcript after a turn');
}

export async function p11(c: Ctx) {
  const { pg } = c;
  const cl = c.rec.names.claude;
  await ensureTranscript(c);
  await pg.goto(BASE);
  await pg.goto(`#/pane/${enc(cl)}`); // a Claude pane opens on its chat
  const shown = await pg.until(
    `(() => { const l = document.getElementById('chat-log'); return !!l && l.style.display !== 'none' && l.querySelectorAll('.chat-item').length; })()`,
    5000,
  );
  const users0 = await pg.ev(
    `window.__wcFirst = document.querySelector('#chat-log .chat-item'), document.querySelectorAll('#chat-log .chat-user').length`,
  );
  // a pane's chat is read-only (its composer is the terminal's): the message goes in through the API
  const readOnly = await pg.ev(`document.getElementById('pane-input').closest('.input-bar').style.display === 'none'`);
  await sendPrompt(c, cl, NOTE_PROMPT);
  const user = await pg.until(
    `document.querySelectorAll('#chat-log .chat-user').length === ${users0 + 1}`,
    10_000,
    200,
  );
  const same = await pg.ev(`document.querySelector('#chat-log .chat-item') === window.__wcFirst`);
  const det = await pg.until(`document.querySelectorAll('#chat-log details.chat-result').length`, 90_000, 300);
  const [items0, top0] =
    await pg.ev(`(() => { const d = [...document.querySelectorAll('#chat-log details.chat-result')].pop(); d.open = true; window.__wcDet = d;
    const l = document.getElementById('chat-log'); l.scrollTop = l.scrollHeight - l.clientHeight - 200; return [l.querySelectorAll('.chat-item').length, l.scrollTop]; })()`);
  const app = await pg.until(`document.querySelectorAll('#chat-log .chat-item').length > ${items0}`, 90_000, 200);
  const [open, top1] = await pg.ev(
    `[window.__wcDet.open && document.contains(window.__wcDet), document.getElementById('chat-log').scrollTop]`,
  );
  // the view toggle is Chat | Term: a tap on each segment, checked by what the drawer shows
  const shows = (id: string) => `document.querySelector('.agent-drawer #${id}')?.style.display !== 'none'`;
  await pg.tapEl(`document.querySelector('#btn-view-toggle [data-mode="terminal"]')`);
  const term = await pg.until(`${shows('terminal-output')} && !(${shows('chat-log')})`, 2000);
  await pg.tapEl(`document.querySelector('#btn-view-toggle [data-mode="chat"]')`);
  const chat = await pg.until(`${shows('chat-log')} && !(${shows('terminal-output')})`, 2000);
  result(
    c,
    !shown.timeout &&
      readOnly &&
      !user.timeout &&
      same &&
      !det.timeout &&
      !app.timeout &&
      open &&
      Math.abs(top1 - top0) <= 1 &&
      !term.timeout &&
      !chat.timeout,
    'P11',
    `chat=${ms(shown)},readOnly=${readOnly},userAdded=${ms(user)},firstNodeKept=${same},result=${ms(det)},append=${ms(app)},detailsOpen=${open},scrollDelta=${top1 - top0},toggle=${!term.timeout && !chat.timeout}`,
    'chat within 5s, no composer in it; a message adds 1 .chat-user, first node kept; an open tool result stays open and scrollTop holds (+-1px) across an append; the view toggle switches to the terminal and back',
  );
}

/** P10-T2: from wc-claude in chat, straight to #/pane/<wc-shell> (no transcript): its server watch is the terminal's,
 *  so with the socket up (no polling) a line wc-shell prints reaches #term-live within 3s. */
export async function p10t2(c: Ctx) {
  const { pg, rec } = c;
  const { claude: cl, shell } = rec.names;
  await ensureTranscript(c);
  await pg.goto(BASE);
  await pg.goto(`#/pane/${enc(cl)}`);
  const chat = await pg.until(
    `(() => { const l = document.getElementById('chat-log'); return !!l && l.style.display !== 'none'; })()`,
    5000,
  );
  if (chat.timeout) throw new Error('wc-claude not shown in chat');
  const t0 = Date.now();
  await pg.ev(`location.hash = ${js(`#/pane/${enc(shell)}`)}`);
  if ((await pg.until(`document.getElementById('term-live')?.textContent.includes('wc-A')`, 5000)).timeout)
    throw new Error("wc-shell's screen not shown");
  await sleep(1000);
  const watch = pg.wsSent
    .filter((f) => f.t >= t0 && /"type":"(un)?watch_/.test(f.payload))
    .map((f) => JSON.parse(f.payload).type);
  const connected = await pg.ev(`document.getElementById('conn-dot').classList.contains('connected')`);
  const mark = `wc-live-${Date.now() % 100000}`;
  mutate(rec, shell, ['pane', 'run', shell, `# ${mark}`]);
  const live = await pg.until(`document.getElementById('term-live').textContent.includes(${js(mark)})`, 3000);
  result(
    c,
    connected && !live.timeout,
    'P10-T2',
    `connected=${connected},watchesSent=${watch.join('+') || 'none'},marker=${ms(live)}`,
    "from wc-claude's chat to #/pane/<wc-shell>: a line wc-shell prints shows in #term-live within 3s (the socket up, so no polling)",
  );
  await pg.goto(BASE);
}

export async function p15t2(c: Ctx) {
  const { pg } = c;
  const cl = c.rec.names.claude;
  await pg.goto(`#/pane/${enc(cl)}`);
  // rename through the UI (⋮ → Rename…): the POST answers ok, a "Renamed" toast shows, herdr has the new name.
  guard(c.rec, cl);
  await pg.tapEl(`document.getElementById('btn-agent-menu')`);
  await pg.tapEl(`document.getElementById('am-rename')`);
  await pg.ev(`document.getElementById('rn-name').value = 'wc-renamed'`);
  const save = await pg.at(`document.getElementById('rn-save')`);
  const tr = Date.now(); // right before the tap: a fast response still counts
  await pg.tap(save.x, save.y);
  // the toast and herdr's name, polled side by side within the same 3s; the herdr CLI call is synchronous,
  // so its answer counts only if it came back by the deadline
  const deadline = tr + 3000;
  const [toast, named] = await Promise.all([
    pg.until(
      `[...document.querySelectorAll('.toast')].some((t) => /Renamed/.test(t.textContent))`,
      deadline - Date.now(),
    ),
    waitFn(
      () => herdr(['agent', 'get', cl]).agent?.name === 'wc-renamed' && Date.now() <= deadline,
      deadline - Date.now(),
      200,
    ),
  ]);
  const ok = pg.resps.find((x) => x.t >= tr && x.url.endsWith(`/api/panes/${enc(cl)}/rename`))?.status;
  const r = { timeout: toast.timeout || named.timeout || ok !== 200, ms: Date.now() - tr };
  result(
    c,
    !r.timeout,
    'P15-T2',
    `renamePost=${ok},toast=${ms(toast)},herdrName=${ms(named)}`,
    "UI rename: POST ok, a 'Renamed' toast and herdr's agent name wc-renamed within 3s",
  );
  await pg.goto(BASE);
}
